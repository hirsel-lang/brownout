# Brownout

Build a robot whose brain has to fit on its chip. Brownout is a multiplayer robot arena with 60 Hz physics and a 30 Hz electronic control unit (ECU) in every bot. Holding the high-voltage pad earns points and halves your step budget. The server, simulation and brains are 100% pure Hirsel. Each brain runs inside the arena process with zero containers and zero Wasm.

## Run a match

From the repository root, build one native executable with the pinned Hirsel toolchain. The local build grants loopback access on port 8097 and directory access to the project.

```sh
hirsel build --limit 536870912 \
  --grant 'Net=Listen 127.0.0.1/32 8097-8097' --grant Clock --grant Tasks \
  --grant Stdout --dir . -o ./brownout
./brownout serve --listen 127.0.0.1:8097 --bots 60
```

Open `http://127.0.0.1:8097/`. Spawn a premade to take its pilot link. Throttle drives forward or reverse, and steering turns the chassis. On Flipper and Plow, action A fires the arm or EMP. On Drum and Bar, holding action B cuts power to the spinner. Switch to auto to let the same brain fight with its radar. Selecting a bot inspects it.

```sh
./brownout drill                  # Run all six deterministic drills
./brownout drill self_right       # Watch the verdict for the flipper arm
./brownout bench --bots 60 --ticks 600
./brownout check bots/wedge/blueprint.json bots/wedge/brain.hirsel
```

The benchmark reports median, p99 and worst tick time in microseconds. The checker prints a chassis plan, part costs and any ECU refusal. A rejected design or brain returns a failing exit status.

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

Each bot supplies `boot()` and a pure `tick(pilot, sense, memory)` that returns a command and the next memory. The arena grants the brain sensor values and pilot input. It wraps the call in `bound bytes { bound steps { isolate(...) } }`. A fault cuts the actuators for 90 physics ticks (1.5 seconds) and preserves the previous memory. The containment drill compares nearby bots tick for tick against a second arena with the same chassis and idle gremlin brains. [Bot ABI](botapi/abi.hirsel) · [ECU runner](src/brains.hirsel) · [Drills](src/drill.hirsel)

The v1 source checker accepts up to 32 KiB, rejects call cycles and function values, and limits inline arrays and record fields to 32 each. A module allowlist excludes host capabilities and bulk operations such as hashing. These checks address stack exhaustion (FAIL-15) and unmetered bulk core operations (MEM-30) while the upstream lanes progress. Element and field counts bound individual declarations. A 256-byte native stack-frame guarantee would also require compiler layout information.

The server links the roster at build time. The local `check` command validates a blueprint and optional brain source. Brownout's planned `mcp@1` integration is separate from the live match protocol.

## Verify a local server

Start a fresh server with custom bots enabled. From the repository root, build
with the pinned Hirsel toolchain on `PATH`.

```sh
hirsel_bin=$(readlink -f "$(command -v hirsel)")
toolchain=$(dirname "$hirsel_bin")
profile="$PWD/work/browser-probe-exec.toml"
sh tools/gen_exec_profile.sh "$hirsel_bin" "$profile" work/browser-probe
"$hirsel_bin" build --release --limit 536870912 --entry brownout@1/main/main_exec \
  --grant 'Net=Listen 127.0.0.1/32 8097-8097' --grant Clock --grant Tasks \
  --grant Random --grant Stdout --grant "Exec=$profile hirsel" --dir . -o work/browser-probe-server
```

On Linux, the pinned Exec worker discovers its link kit at the filesystem root.
Mount the kit there inside a local container and bind the server to loopback.

```sh
docker run --rm --init --network host --security-opt seccomp=unconfined \
  --user "$(id -u):$(id -g)" --workdir "$PWD" \
  -v "$PWD:$PWD:ro" -v "$PWD/work/browser-probe:$PWD/work/browser-probe" \
  -v "$hirsel_bin:$hirsel_bin:ro" \
  -v "$toolchain/hirsel-core-toolchain.json:/hirsel-core-toolchain.json:ro" \
  -v "$toolchain/core-packages:/core-packages:ro" -v "$toolchain/runtime:/runtime:ro" \
  -v "$toolchain/link:/link:ro" -v "$toolchain/bin/ld.lld:/bin/ld.lld:ro" \
  ubuntu:24.04 ./work/browser-probe-server "--hirsel-exec=$profile hirsel" \
  serve --listen 127.0.0.1:8097 --work-dir work/browser-probe
```

With Chrome and `chromedriver` or Firefox and `geckodriver` installed, run this
from another terminal. The optional port defaults to 8097 on loopback.

```sh
python3 -I tools/verify_browser.py
```

## Deploy to Fly.io

The Dockerfile builds the server, then packages the native executable, bots and static web client. Fly serves the arena on internal port 8080.

```sh
flyctl deploy --ha=false
# Or build locally with a local Hirsel toolchain directory:
DOCKER_BUILDKIT=1 docker build --build-context hirsel-toolchain="$HOME/.hirsel/current" \
  -t registry.fly.io/hirsel-brownout:latest .
flyctl auth docker && docker push registry.fly.io/hirsel-brownout:latest
flyctl deploy --image registry.fly.io/hirsel-brownout:latest --ha=false
```
