# Changelog

Notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Software requirements specification
- Repository structure, community files, workflows and checks
- Validation of the configuration at startup
- MCP endpoint over Streamable HTTP, with an access token
- Several WhatsApp accounts, each with its own browser, that sign in with a QR code
- Docker image and Compose file
- Accounts and sessions kept on the data volume, and connected again after a restart

### Removed

- `CHROME_LOW_MEMORY` and the limits of 512 MB and a tenth of a processor in `compose.yaml`

[Unreleased]: https://github.com/MAnasLatif/wa-mcp/commits/main
