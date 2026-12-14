# Why this server exists

`mcp-kinetic-gain` gives MCP clients one entry point for the Kinetic Gain Protocol Suite. The current source declares 75 tools across 12 spec families, cross-spec operations, and DefenseTech checks. The CLI also validates local JSON documents against the bundled schemas.

The server is useful when an operator already has a document or URL and needs to inspect its declared fields, validate its structure, compare versions, check a hash, or prepare an audit event. Most tools are deterministic or read from a supplied URL. The source version of `audit_event_emit` requires a configured URL and token plus `AUDIT_STREAM_ALLOW_EMIT=true`. It uses a fixed process label. The shared credential cannot identify a human or establish tenant ownership. Require separate approval in the client.

The boundary matters. A schema pass does not prove that an organization meets a law, that a signer owns a key, or that a remote document is trustworthy. Those conclusions require evidence and review outside this package. See [README.md](../README.md) for installation, network behavior, and the tool catalog.
