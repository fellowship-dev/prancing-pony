# Private chat MLS experiment

This synthetic harness runs the same browser-to-agent and device-removal scenarios with RFC 9420 suite 1 and the experimental ts-mls suite `0xf017`. The latter combines X-Wing (X25519 and ML-KEM-768) with ML-DSA-65 signatures and AES-256-GCM. The fixture checks the suite on each device and refuses a classical KeyPackage in the experimental room. Run `npm test` in the isolated proof directory after installing the pinned dependencies on authorized CI with Node 24 and Chrome.

The experimental suite uses a private-use identifier and differs from the IETF MLS post-quantum draft's proposed suites. It exercises both post-quantum key establishment and signatures across Chrome and Node using one implementation. It provides experimental evidence for the integration and carries no production privacy claim. [ts-mls suite definitions](https://github.com/LukaJCB/ts-mls) · [IETF MLS post-quantum draft](https://datatracker.ietf.org/doc/draft-ietf-mls-pq-ciphersuites/)

## Release criteria for the post-quantum claim

The change enabling encrypted private conversations should pin a reviewed interoperable suite with post-quantum key establishment and signatures, and enforce it in every supported browser and agent. Verify the exact suite and wire identifiers against the approved specification and an independent implementation. Require equivalent protection for device identity credentials and enrollment. Gate creation, joining, upgrades and reopen on capability checks that fail closed against classical fallback, including after rollback. Verify device removal, stale clients, restart and replay on the release candidate. Only apply the claim to conversations and messages protected by that suite. Messages sent in earlier plaintext or classical generations keep their original exposure.

After those checks pass on the released path, product wording can say “Private conversations use end-to-end encryption designed to resist attacks by quantum computers.” Conversation participants and their admitted devices and runtimes can read messages by design.
