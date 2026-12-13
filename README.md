# CodeBot-Servers

This repository has the CodeBot servers: the remote API (signal, relay), the home stack, the status page and the chat app manifests.

CodeBot is split into 4 repositories:

- [ibrahimbisen/CodeBot](https://github.com/ibrahimbisen/CodeBot): the Mac app (and the shared packages)
- [ibrahimbisen/CodeBot-Phone](https://github.com/ibrahimbisen/CodeBot-Phone): the phone app
- [ibrahimbisen/CodeBot-Servers](https://github.com/ibrahimbisen/CodeBot-Servers): the servers
- [ibrahimbisen/CodeBot-Extension](https://github.com/ibrahimbisen/CodeBot-Extension): the browser extension

## Contents

- `remote/`: the remote API (`remote/api`), the Docker Compose stacks, TURN and nginx.
- `apps/status`: the status page (Cloudflare Worker).
- `apps/site-router`: a copy of the sites router from the Mac app repository (the account service Worker serves it).
- `apps/discord-app`, `apps/slack-app`, `apps/telegram-app`: chat app manifests and notes.
- `apps/auth-api`: a copy of the account service from the Mac app repository, for the home stack image (`remote/account/Dockerfile`). Its type check runs in the Mac app repository.
- `packages/`: copies of the shared packages. See [SHARED-PACKAGES.md](SHARED-PACKAGES.md).

The history of these folders comes from the Mac app repository.

## Check

```sh
bun install --ignore-scripts
bun run typecheck
```

License: PolyForm Noncommercial 1.0.0 (see LICENSE and NOTICE).
