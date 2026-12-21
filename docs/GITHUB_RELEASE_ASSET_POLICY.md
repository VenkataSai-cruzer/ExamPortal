# GitHub Release Asset Policy

- Use a PRIVATE GitHub source repository.
- Publish versioned distributable packages as PRIVATE GitHub Release assets.
- Source commits must not contain installers, databases, credentials, or release staging folders.
- Release assets may include only changed components plus manifest, checksums, and signature.
- Developer publishing credentials stay outside source code.
- College server uses a separate read-only download credential.
- Manifest signing private key stays on the developer machine or secure signing environment.
- College server stores only the verification public key.
EOF