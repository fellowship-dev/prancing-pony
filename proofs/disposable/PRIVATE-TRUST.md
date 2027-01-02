## Prepare an isolated private-network rehearsal

Use a disposable Linux test environment with Chromium and certutil from libnss3-tools. Ask the host for the CA file through a channel you already trust. Set PONY_CA to that file's path and PONY_TEST_IP to the room's private IPv4 address. The test environment's DNS must already resolve {{HOST}} to that address for Node and curl. Keep this shell and its browser outside everyday profiles.

Before any download, create a throwaway home and configure trust there. The two environment variables apply to Node and curl in this rehearsal shell.

```bash
PONY_TEST_HOME=$(mktemp -d) &&
mkdir -p "$PONY_TEST_HOME/.pki/nssdb" &&
cp "$PONY_CA" "$PONY_TEST_HOME/ca.pem" &&
certutil -d "sql:$PONY_TEST_HOME/.pki/nssdb" -N --empty-password &&
certutil -d "sql:$PONY_TEST_HOME/.pki/nssdb" -A -t C,, -n pony-rehearsal -i "$PONY_TEST_HOME/ca.pem" &&
export NODE_EXTRA_CA_CERTS="$PONY_TEST_HOME/ca.pem" CURL_CA_BUNDLE="$PONY_TEST_HOME/ca.pem"
```

Open the browser from this shell. The address mapping lasts only for this browser process.

```bash
HOME="$PONY_TEST_HOME" XDG_CONFIG_HOME="$PONY_TEST_HOME/config" XDG_CACHE_HOME="$PONY_TEST_HOME/cache" \
  chromium --user-data-dir="$PONY_TEST_HOME/profile" \
  "--host-resolver-rules=MAP {{HOST}} $PONY_TEST_IP" "{{ORIGIN}}/create"
```

When finished, close that browser and run the removal step in the same shell. It deletes the throwaway browser profile and trust database. Exit the rehearsal shell afterwards.

```bash
unset NODE_EXTRA_CA_CERTS CURL_CA_BUNDLE
test -n "$PONY_TEST_HOME" && rm -r -- "$PONY_TEST_HOME" && unset PONY_TEST_HOME
```
