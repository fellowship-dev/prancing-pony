use base64::{engine::general_purpose::STANDARD, Engine};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_rust_crypto::OpenMlsRustCrypto;
use serde_json::{json, Value};
use std::error::Error;
use std::io::{self, BufRead, Write};
use std::time::{Duration, Instant};
use openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};

const ID: &str = "agent-runtime";
const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

struct Peer {
    provider: OpenMlsRustCrypto,
    signer: SignatureKeyPair,
    package: MlsMessageOut,
    group: Option<MlsGroup>,
    sponsor_key: Option<Vec<u8>>,
    checkpoint_key: Option<Vec<u8>>,
    unguarded_control: bool,
    pending_challenge: Option<(String, Instant)>,
}

fn wire(message: &MlsMessageOut) -> Result<Value> {
    Ok(json!(STANDARD.encode(message.tls_serialize_detached()?)))
}

fn argument(value: &Value) -> Result<&str> {
    value.as_str().ok_or_else(|| "Expected string argument".into())
}

fn message(value: &Value) -> Result<MlsMessageIn> {
    Ok(MlsMessageIn::tls_deserialize_exact(STANDARD.decode(argument(value)?)?)?)
}

impl Peer {
    fn new(checkpoint_key: Option<Vec<u8>>, unguarded_control: bool) -> Result<Self> {
        let provider = OpenMlsRustCrypto::default();
        let signer = SignatureKeyPair::new(SUITE.signature_algorithm())?;
        let credential = CredentialWithKey {
            credential: BasicCredential::new(ID.as_bytes().to_vec()).into(),
            signature_key: signer.to_public_vec().into(),
        };
        let package = KeyPackage::builder().build(SUITE, &provider, &signer, credential)?;
        Ok(Self {
            provider,
            signer,
            package: package.into(),
            group: None,
            sponsor_key: None,
            checkpoint_key,
            unguarded_control,
            pending_challenge: None,
        })
    }

    fn verify_checkpoint(&mut self, envelope: &Value) -> Result<()> {
        if self.unguarded_control {
            return Ok(());
        }
        let key = self.checkpoint_key.as_ref().ok_or("Checkpoint verification key required")?;
        let (nonce, issued) = self.pending_challenge.take().ok_or("Checkpoint challenge required")?;
        if issued.elapsed() > Duration::from_secs(2) {
            return Err("Checkpoint challenge expired".into());
        }
        if envelope.is_null() {
            return Err("Checkpoint unavailable".into());
        }
        let payload = argument(&envelope["payload"])?;
        let signature = STANDARD.decode(argument(&envelope["signature"])?)?;
        self.provider.crypto().verify_signature(
            SUITE.signature_algorithm(), payload.as_bytes(), key, &signature,
        ).map_err(|_| "Checkpoint signature invalid")?;
        let claims: Value = serde_json::from_str(payload)?;
        if claims["version"] != "pony-mls-checkpoint-v1" || claims["nonce"] != nonce {
            return Err("Checkpoint challenge mismatch".into());
        }
        let group = self.group.as_ref().ok_or("No group")?;
        let mut roster: Vec<_> = group.members()
            .map(|member| STANDARD.encode(member.signature_key))
            .collect();
        roster.sort_unstable();
        if claims["group"] != STANDARD.encode(group.group_id().as_slice())
            || claims["epoch"] != group.epoch().as_u64().to_string()
            || claims["roster"] != json!(roster)
        {
            return Err("Checkpoint membership mismatch".into());
        }
        Ok(())
    }

    fn call(&mut self, command: Value) -> Result<Value> {
        let args = &command["args"];
        match argument(&command["method"])? {
            "beginSend" => {
                self.checkpoint_key.as_ref().ok_or("Checkpoint verification key required")?;
                let nonce = STANDARD.encode(self.provider.rand().random_array::<32>()?);
                self.pending_challenge = Some((nonce.clone(), Instant::now()));
                Ok(json!(nonce))
            }
            "suiteId" => Ok(json!(u16::from(SUITE))),
            "publicIdentity" => Ok(json!([ID, STANDARD.encode(self.signer.to_public_vec())])),
            "pin" => {
                let entries = args[0].as_array().ok_or("Expected fixture pins")?;
                let sponsor = entries.iter().find(|entry| entry[0] == "owner-browser")
                    .ok_or("Missing owner-browser pin")?;
                self.sponsor_key = Some(STANDARD.decode(argument(&sponsor[1])?)?);
                Ok(Value::Null)
            }
            "keyPackage" => wire(&self.package),
            "join" => {
                let MlsMessageBodyIn::Welcome(welcome) = message(&args[0])?.extract() else {
                    return Err("Expected an MLS Welcome".into());
                };
                let staged = StagedWelcome::new_from_welcome(
                    &self.provider, &MlsGroupJoinConfig::default(), welcome, None,
                )?;
                let sponsor = staged.welcome_sender()?;
                if Some(sponsor.signature_key().as_slice()) != self.sponsor_key.as_deref()
                    || staged.group_context().group_id().as_slice() != argument(&args[1])?.as_bytes()
                {
                    return Err("Wrong fixture sponsor or conversation".into());
                }
                self.group = Some(staged.into_group(&self.provider)?);
                Ok(Value::Null)
            }
            "send" => {
                self.verify_checkpoint(&args[1])?;
                let group = self.group.as_mut().ok_or("No group")?;
                let packet = group.create_message(&self.provider, &self.signer, argument(&args[0])?.as_bytes())?;
                wire(&packet)
            }
            "receive" => {
                let group = self.group.as_mut().ok_or("No group")?;
                let protocol = message(&args[0])?.try_into_protocol_message()?;
                let packet = group.process_message(&self.provider, protocol)?;
                let Sender::Member(sender) = packet.sender() else {
                    return Err("Expected a member sender".into());
                };
                let sender = sender.u32();
                match packet.into_content() {
                    ProcessedMessageContent::ApplicationMessage(app) => {
                        Ok(json!({"text": String::from_utf8(app.into_bytes())?, "sender": sender}))
                    }
                    ProcessedMessageContent::StagedCommitMessage(commit) if sender == 0 => {
                        group.merge_staged_commit(&self.provider, *commit)?;
                        Ok(Value::Null)
                    }
                    _ => Err("Expected application data or an owner commit".into()),
                }
            }
            _ => Err("Unknown fixture operation".into()),
        }
    }
}

fn main() -> Result<()> {
    let setting = std::env::args().nth(1);
    let unguarded_control = setting.as_deref() == Some("--unguarded-control");
    let checkpoint_key = setting.filter(|_| !unguarded_control)
        .map(|key| STANDARD.decode(key))
        .transpose()?;
    let mut peer = Peer::new(checkpoint_key, unguarded_control)?;
    let mut stdout = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let reply = match peer.call(serde_json::from_str(&line?)?) {
            Ok(value) => json!({ "value": value }),
            Err(error) => json!({ "error": error.to_string() }),
        };
        writeln!(stdout, "{reply}")?;
        stdout.flush()?;
    }
    Ok(())
}
