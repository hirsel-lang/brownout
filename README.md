# Brownout

Build a robot whose brain has to fit on its chip. Brownout is a multiplayer robot arena with 60 Hz physics and a 30 Hz electronic control unit (ECU) in every bot. Holding the high-voltage pad earns points and halves your step budget. The server, simulation and brains are 100% pure Hirsel. Premade brains run in the arena process. Published player brains run in the workshop's zero-capability `bots` pool.

## Run the Places

Build from the workspace root with the Hirsel toolchain and its bundled Runner and Store packages.

```sh
mkdir -p bin data/lobby data/arena data/workshop
tools/workshop-closure
hirsel build workshop --locked -o bin/workshop-place
hirsel build lobby --locked -o bin/lobby-place
hirsel build arena --locked -o bin/arena-place
hirsel build . --locked -o bin/brownout
hirsel sdk ts arena --locked -o sdk/arena
hirsel sdk ts lobby --locked -o sdk/lobby
```

The lobby reads the generated manifests in `sdk/` to serve both Place bindings and their shared browser client at `/sdk/`. Regenerate the bindings whenever the arena or lobby changes. When upgrading the SDK runtime, generate both bindings under a fresh `sdk/` directory.

For a container build, supply the same installed toolchain with `docker build --build-context hirsel-toolchain="$HIRSEL_PREFIX" -t brownout .`.

The lobby, arena and workshop use separate Disk Stores. Give each instance its own working directory and mount its writable Store under `data/lobby`, `data/arena` or `data/workshop`. Initialize the lobby and start it on port 8080.

```sh
bin/lobby-place --hirsel-install
bin/lobby-place
```

Run the workshop on the same host as the arena. Its private loopback listener serves the arena tick owner and the lobby's workshop tooling. The workshop uses the installed Hirsel CLI as its designated compiler worker and loads bot modules into its `bots` pool.

```sh
bin/workshop-place --hirsel-install
bin/workshop-place --hirsel-compiler-worker="$(command -v hirsel)"
```

With the lobby and workshop listening, install and start the public arena from another terminal.

```sh
bin/arena-place --hirsel-install
bin/arena-place
```

The lobby serves the site at `/` and exposes its typed entries at `/hirsel`. From the local pair, run `hirsel call bin/lobby-place --url ws://127.0.0.1:8080/hirsel -- arenas/list_arenas` to read the public directory. A player binds with 32 random bytes and keeps that credential for subsequent sessions. Private arena creation takes a caller-chosen join code of 8 to 64 bytes and an optional passcode. Lookup admits the bound player. Creation returns the ID, seed, floor, hazard setting and port. Only the creator may change its bot floor, within the allocated budget. The lobby reserves up to eight persistent private arenas and 200 private floor bots in total. Closing a client leaves its arena and reservation in place.

The supplied `arena.hcfg` selects public arena 1. Provision a separate working directory for each additional arena slot (2 through 9). From the checkout, copy the real configuration and asset files into that directory.

```sh
mkdir -p instances/arena-2/data/arena
cp arena.hcfg browser.hcfg instances/arena-2/
cp -RL bots instances/arena-2/
```

Set the ID, seed, floor and hazard setting in the new `arena.hcfg` to the values returned by creation. Start the arena executable with that directory as its working directory. Each instance listens on port 8096 plus its ID and checks the bound player and assignment against the lobby on loopback. Its tick owner advances the world in memory at 60 Hz and sends a complete image through the watch-only Room every third tick. Each image carries the tick and design revision. A watcher that joins or misses pages takes the next complete image from one Room incarnation. Store checkpoints the world at 1 Hz and when roster, floor or results change. A restart resumes that checkpoint with its PCG stream and ECU memory. Up to one second of simulation and uncheckpointed driving inputs may be lost. The premade design revision binds the roster and the linked brain code.

The lobby serves static files and Runner wire sessions. Each lobby and arena reads `browser.hcfg` at startup. It lists the permitted page origins, including the local lobby and `https://brownout.hirsel.ai`. Native Runner clients may omit the `Origin` header. The page admits the player through the lobby's `arenas/lookup`, then opens a session on the arena's own port, reads its `session/layout` query and watches the `session/admission` Room for snapshots. Driving inputs go to `main/input`. Spawn requests go to `session/spawn`, which returns the pilot number carried in the bot's pose. The workshop selects the caller's published design when they request a custom spawn. The arena checkpoints that chassis, its ECU generation and its memory with the physics state. Respawn to drive a new publication. If the workshop cannot answer in time, it refuses the spawn and the arena keeps ticking. A custom ECU that misses its frame leaves its memory intact and idles for that step. The public MCP mount is pending.

## Browser check

With the lobby, workshop and public arena running, drive the game page and its SDK clients in headless Chrome or Firefox. The probe uses `hirsel call` to publish a design for its test player first. Set `HIRSEL` and `BROWNOUT_WORKSHOP` if the CLI or workshop executable live outside their usual paths. `--private` also joins a private arena created through `arenas/create` and running on its own port.

```sh
python3 -I tools/verify_browser.py --private CODE:PASSCODE
```

## Workshop law

Run from the workspace root after building the closure. The law uses the public bot sources and a fresh in-memory Store.

```sh
hirsel test workshop --exact local/workshop@1/law/two_players \
  --dir workshop/closure --dir bots \
  --grant Compiler --grant Loader=bots --grant Clock --set tests.root_limit=268435456
```

## Robot tools

```sh
bin/brownout drill
bin/brownout drill self_right
bin/brownout bench --bots 60 --ticks 600
bin/brownout --hirsel-compiler-worker="$(command -v hirsel)" check bots/wedge/blueprint.json bots/wedge/brain.hirsel
```

## Arena laws

The scenarios read the committed bot assets and use a fresh directory for their Stores.

```sh
scratch=$(mktemp -d)
hirsel test arena --exact local/arena@1/scenario/resume_at_last_checkpoint \
  --dir bots --dir "$scratch" --grant Clock --grant Tasks --set tests.root_limit=268435456
hirsel test arena --exact local/arena@1/scenario/seeded_room_image \
  --dir bots --dir "$scratch" --grant Clock --grant Tasks \
  --grant 'Net=Listen 127.0.0.1/32 0-65535;Connect 127.0.0.1/32 0-65535' \
  --set tests.root_limit=268435456
hirsel test arena --exact local/arena@1/scenario/workshop_down_spawn \
  --dir bots --dir "$scratch" --grant Clock --grant Tasks \
  --grant 'Net=Listen 127.0.0.1/32 0-65535;Connect 127.0.0.1/32 0-65535' \
  --set tests.root_limit=268435456
hirsel test arena --filter local/arena@1/tests/ --dir bots --set tests.root_limit=268435456
rmdir "$scratch"
```

## Spend 100 points

Fit one core and up to 23 other parts on a 7 × 5 × 2 grid. Structural cells must connect face-to-face to the core. Bolt wheels and devices to that structure. A design can use up to 14 structural cells, six wheels, eight devices and six collision proxies.

| Part | Points | Part | Points |
| --- | ---: | --- | ---: |
| Core | 0 | Radar | 6 |
| LightFrame | 2 | Ram | 14 |
| Wedge | 3 | Flipper | 18 |
| HeavySteel | 4 | EmpPulse | 20 |
| GripWheel | 4 | VerticalDrum | 24 |
| | | HorizontalBar | 26 |

The chip comes out of the same budget. Steps and bytes apply to one ECU tick.

| Chip tier | Points | Steps | Bytes |
| --- | ---: | ---: | ---: |
| 0 | 0 | 500 | 4,096 |
| 1 | 8 | 2,000 | 16,384 |
| 2 | 18 | 8,000 | 65,536 |

| Premade | Points with chip | How it fights |
| --- | ---: | --- |
| Wedge | 65 | Pushes rivals toward the moat and backs up for another run when pinned. |
| Flipper | 70 | Gets under a rival and fires its arm. The same stroke can right an inverted chassis. |
| Drum | 82 | Uses radar to choose a reachable rival and lifts it with a vertical drum. |
| Bar | 74 | Swats rivals sideways and reverses to let the horizontal bar spin up again. |
| Plow | 93 | Uses six wheels and steel armour to shove rivals after an EMP cuts their step budget. |

## Inside a brain tick

Each bot supplies `boot()` and a pure `tick(pilot, sense, memory)` that returns a command and the next memory. The arena grants the brain sensor values and pilot input. It wraps the call in `bound bytes { bound steps { isolate(...) } }`. A fault cuts the actuators for 90 physics ticks (1.5 seconds) and preserves the previous memory. The containment drill compares nearby bots tick for tick against a second arena with the same chassis and idle gremlin brains. [Bot ABI](botapi/abi.hirsel) · [ECU runner](arena/brains.hirsel) · [Drills](arena/drill.hirsel)

The v1 source checker accepts up to 32 KiB, rejects call cycles and function values, and limits inline arrays and record fields to 32 each. A module allowlist excludes host capabilities and bulk operations such as hashing. These checks address stack exhaustion (FAIL-15) and unmetered bulk core operations (MEM-30) while the upstream lanes progress. Element and field counts bound individual declarations. A 256-byte native stack-frame guarantee would also require compiler layout information.

The server links the roster at build time. The local `check` command validates a blueprint and optional brain source. Brownout's planned `mcp@1` integration is separate from the live match protocol.
