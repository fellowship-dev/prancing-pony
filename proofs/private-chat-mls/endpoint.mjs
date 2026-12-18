import {
  base64ToBytes, bytesToBase64, contentTypes, createApplicationMessage, createCommit, createGroup,
  decode, defaultCredentialTypes, defaultProposalTypes, encode, generateKeyPackage,
  getCiphersuiteImpl, getGroupMembers, getLeafNodeAt, joinGroup, mlsMessageDecoder, mlsMessageEncoder,
  processKeyPackage, processMessage, protocolVersions, wireformats, zeroOutUint8Array,
} from "ts-mls";
import { checkpointGate } from "./checkpoint-client.mjs";

const encodeText = new TextEncoder();
const decodeText = new TextDecoder();

function decodeFrame(wire, expected) {
  const frame = decode(mlsMessageDecoder, base64ToBytes(wire));
  if (!frame || !expected.includes(frame.wireformat)) throw new Error("Unexpected MLS frame");
  return frame;
}

export async function endpoint(identity, suite, checkpoint = {}) {
  const gate = await checkpointGate(checkpoint);
  const cipherSuite = await getCiphersuiteImpl(suite);
  const keys = await generateKeyPackage({
    cipherSuite,
    credential: { credentialType: defaultCredentialTypes.basic, identity: encodeText.encode(identity) },
  });
  let state;
  let pins;
  const context = {
    cipherSuite,
    authService: {
      batchSize: 32,
      async validateCredentialBatch(batches) {
        const valid = batches.flat().every(({ credential, signaturePublicKey }) =>
          credential.credentialType === defaultCredentialTypes.basic &&
          pins.get(decodeText.decode(credential.identity)) === bytesToBase64(signaturePublicKey));
        return valid ? { kind: "ok" } : { kind: "error", error: "Unpinned device key" };
      },
    },
  };

  function adopt(result) {
    state = result.newState;
    result.consumed.forEach(zeroOutUint8Array);
  }

  async function commit(extraProposals) {
    const result = await createCommit({ context, state, extraProposals, ratchetTreeExtension: true });
    adopt(result);
    return {
      commit: bytesToBase64(encode(mlsMessageEncoder, result.commit)),
      welcome: result.welcome ? bytesToBase64(encode(mlsMessageEncoder, result.welcome)) : null,
    };
  }

  function membershipCheckpoint() {
    const { groupId, epoch } = state.groupContext;
    const roster = getGroupMembers(state).map((leaf) => bytesToBase64(leaf.signaturePublicKey)).sort();
    return { group: bytesToBase64(groupId), epoch: String(epoch), roster };
  }

  return {
    membershipCheckpoint,
    beginSend: gate.beginSend,
    suiteId() {
      return keys.publicPackage.cipherSuite;
    },
    publicIdentity() {
      return [identity, bytesToBase64(keys.publicPackage.leafNode.signaturePublicKey)];
    },
    pin(entries) {
      if (pins) throw new Error("Fixture pins already set");
      pins = new Map(entries);
    },
    keyPackage() {
      return bytesToBase64(encode(mlsMessageEncoder, {
        keyPackage: keys.publicPackage,
        version: protocolVersions.mls10,
        wireformat: wireformats.mls_key_package,
      }));
    },
    async create(groupId) {
      state = await createGroup({
        context, groupId: encodeText.encode(groupId),
        keyPackage: keys.publicPackage, privateKeyPackage: keys.privatePackage,
      });
    },
    async add(wire) {
      const { keyPackage } = decodeFrame(wire, [wireformats.mls_key_package]);
      if (keyPackage.cipherSuite !== cipherSuite.id) throw new Error("Wrong MLS cipher suite");
      return commit([await processKeyPackage({ context, state, keyPackage })]);
    },
    async join(wire, groupId) {
      const { welcome } = decodeFrame(wire, [wireformats.mls_welcome]);
      if (welcome.cipherSuite !== cipherSuite.id) throw new Error("Wrong MLS cipher suite");
      const joined = await joinGroup({ context, welcome, keyPackage: keys.publicPackage, privateKeys: keys.privatePackage });
      if (decodeText.decode(joined.groupContext.groupId) !== groupId) throw new Error("Wrong conversation");
      state = joined;
    },
    async remove(leafIndex, expectedIdentity) {
      const leaf = getLeafNodeAt(state, leafIndex);
      if (!leaf || decodeText.decode(leaf.credential.identity) !== expectedIdentity) throw new Error("Wrong leaf");
      return commit([{ proposalType: defaultProposalTypes.remove, remove: { removed: leafIndex } }]);
    },
    async send(text, envelope) {
      await gate.verify(envelope, membershipCheckpoint);
      const result = await createApplicationMessage({ context, state, message: encodeText.encode(text) });
      adopt(result);
      return bytesToBase64(encode(mlsMessageEncoder, result.message));
    },
    async receive(wire, { currentEpochOnly = false } = {}) {
      const message = decodeFrame(wire, [wireformats.mls_private_message, wireformats.mls_public_message]);
      if (currentEpochOnly && message.wireformat === wireformats.mls_private_message &&
          message.privateMessage.contentType === contentTypes.application &&
          message.privateMessage.epoch !== state.groupContext.epoch) {
        throw new Error("Stale application epoch");
      }
      const result = await processMessage({ context, state, message });
      adopt(result);
      return result.kind === "applicationMessage" ?
        { text: decodeText.decode(result.message), sender: result.senderLeafIndex } : null;
    },
  };
}
