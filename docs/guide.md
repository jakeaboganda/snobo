# Snobo guide

Everything the [README](../README.md) leaves out: setup, controls, how the physics behaves, and how the code is laid out.

## Run it

```sh
npm install
npm run dev        # first start also downloads the 5.5 MB pose model
npm test
npm run build && npm run preview
```

You do not need the Blood compiler for any of this: the compiled simulation is in `public/wasm/`.

Webcam mode needs `localhost` or HTTPS. Video is processed in a worker on your machine and is never uploaded.

### Host it from this PC

`npm run serve` serves the built app on `127.0.0.1:8788`. On this PC the `carving-trainer` user service keeps it running from boot. After `npm run build`, just reload the page.

To open it on your other Tailscale devices, first turn on HTTPS certificates under DNS in the Tailscale admin console. Webcam mode needs them. Then run:

```sh
sudo tailscale serve --bg 8788           # share with your own devices
sudo tailscale serve --https=443 off     # stop sharing
systemctl --user disable --now carving-trainer   # stop the server
```

## The simulation: Blood and TypeScript

The 120 Hz simulation (carving, terrain, snow, lifts, other riders, collisions, replay) is written in [Blood](https://github.com/anomalyco/blood) in `sim-core/` and compiled to WebAssembly. TypeScript keeps the drawing, pose tracking, sound and menus. The original TypeScript simulation is still here and gives the same ride. Switch at the bottom of the menu, or add `?engine=wasm` or `?engine=ts` to the address. If the module cannot load, the app uses TypeScript.

```sh
npm run build:wasm     # sim-core/ -> public/wasm/carve_sim.wasm
npm run test:wasm      # Blood tests: carved-turn numbers, random extreme input, exact repeats
npm run bench:sim      # both engines, 10,000 ticks with 250 riders (-- 5000 40 storm for other sizes and snow)
```

Building needs Blood **0.0.23**, `wasm-ld` (Fedora: `lld`) and `clang`. The language is pre-alpha and changes between releases, so stay on that version unless you mean to upgrade. `npm run dev` rebuilds the module when a `.blood` file changes. Commit the rebuilt `.wasm` with its sources.

| File | What it holds |
| --- | --- |
| `sim-core/src/model.blood`, `solver.blood` | Carve model and the rider |
| `terrain.blood`, `micro.blood`, `snow.blood` | Height field, runs, bumps and ice, snow grid |
| `lift.blood`, `traffic.blood`, `pose.blood` | Lifts and the resort loop, other riders, collisions and how riders stand |
| `sim.blood`, `abi.blood` | One tick of everything, the replay tape, and the calls the browser makes |
| `src/engine/` | The interface both engines share, and the views into WebAssembly memory |

`src/engine/layout.ts` mirrors the constants and the report layout in `abi.blood`; change them together. A change to how the ride behaves has to go into both engines, and `tests/engine.test.ts` fails if they part ways. TypeScript still grades the runs and lift platforms into the terrain, because drawing needs that too, and hands the finished height grid over once per slope.

## Whole resorts

The menu lists 436 Japanese ski areas with 4,221 runs and 1,716 lifts, next to the four training slopes. Search in English or Japanese, filter by region, and sort by drop, longest run, number of runs, or what is stored offline. Click a run or a lift on the map to start there. In the headset, use **Featured Resorts & Runs** in the menu.

All runs and lifts of a resort are on one mountain. Ride off one run onto another and the badge at the top left changes with you. Signs at the forks show both ways in Japanese and English: green for beginners, red for intermediates, black for advanced. Glide slowly into any lift's corral to ride it, or press **L** to go to the nearest one. Drag lifts are drawn but cannot be ridden.

The first visit to a resort downloads its height tiles from GSI through this PC. After that it opens without a connection. The 46 featured resorts can be prepared ahead:

```sh
npm run bake-resorts      # height data for the featured resorts, into .cache/resorts
npm run sync-resorts      # rebuild the catalog from OpenSkiData
```

Heights need the app's own server (`npm run dev`, `npm run dev:vr` or `npm run serve`). A plain file host can only show the training slopes and resorts already stored in the browser. Where the 5 m survey has gaps, 10 m data fills them and the edges are blended.

## Terrain

Baked terrain is already in `public/terrain/`. To rebuild it, or to bake somewhere else in Japan:

```sh
npm run fetch-dem                      # all three resorts
npm run fetch-dem -- akakura-kanko     # one resort
npm run fetch-dem -- --id=myrun --bbox=36.70,137.82,36.72,137.86   # S,W,N,E
npm run fetch-pistes                   # refresh run, piste and lift lines from OpenStreetMap
```

Import a custom bake with "Import terrain" in the menu (select both the `.f32` and `.meta.json`). GeoTIFF and 16-bit PNG heightmaps also work. Imported slopes get an automatic fall-line run and last until you reload.

If the baked files are missing, the app builds a procedural mountain from each run's surveyed elevation profile and shows a badge.

## Keys

| Key | Does |
| --- | --- |
| A / D | Heel / toe edge |
| W / S | Weight to nose / tail |
| Space | Retract your knees to unweight |
| Shift | Crouch, release to pop |
| Q / E | Twist your shoulders |
| V | Change camera |
| C | Keyboard or webcam |
| R | Back to the top |
| L | To the nearest lift (whole resorts) |
| Tab / Enter | Fast-forward the lift / skip to the unload ramp |
| T | Report on your last run |
| H / G / M | Hide the display / horizon roll / mute |
| B | Board workshop, from the menu, a run or a pause |
| N | Next sky |
| P | Performance: frame rate, draw calls, simulation time |
| Esc | Pause |

## Webcam setup

Put the camera at about hip height, 2 to 3 m away. Stand side-on with your lead shoulder pointing at the camera and your whole body in view. Follow the wizard: neutral, toe-side drive, heel-side drive. Beeps mark each step.

### What your body does on the snow

The on-screen rider copies your legs, torso, twist, arms and head, starting from the countdown. Posture also changes the ride:

- **Tipping your shoulders into the turn** takes grip off the edge and brings a fall closer. Level shoulders with hips and knees driving in hold better.
- **Locked knees** lose grip on rough snow and leave less room for balance.
- **Looking into the turn** helps the edge take sooner, and a slight shoulder lead tightens the arc. Twisting past 20° still breaks it loose.
- **Arms** count toward your centre of mass, and holding them wide slows a topple.

### Use a phone as the camera

Any phone on the same Wi-Fi can be the camera, with nothing to install.

1. Run `npm run dev:vr` on this PC and open the `https://` address it prints. Phones only allow the camera on an HTTPS page.
2. Choose **Use phone camera (LAN)** in the menu, or **Use Phone Camera (LAN)** in the camera list of the stance setup or the VR pause menu.
3. Scan the QR code. The first time, tap Advanced → Proceed to accept this PC's own certificate, then tap **Start camera**.
4. Prop the phone up so the outline fits you from head to feet. The rear ultrawide lens helps in a small room: pick it from the lens list. **Dim screen** saves the battery.

| Sent by the phone | What it does | Best for |
|---|---|---|
| **Send video** | Direct WebRTC video over the local network, at most 2.5 Mbit/s | The desktop |
| **Send pose only** | The phone finds the body itself and sends 33 points, 944 bytes a frame | A Pico 4, or a slow PC |

In VR the headset still steers, and the phone adds what it cannot feel: hips pushed into the turn, bent knees, and folding at the waist. If no frame arrives for half a second the run pauses with "Tracking Lost" and carries on by itself when the phone is back.

Nothing goes to the internet: the QR code is drawn here, and the connection uses local addresses only. The server lets one phone join each four-character room. If the phone cannot open the page, allow the port through this PC's firewall and check that the Wi-Fi does not isolate its devices from each other.

## Virtual reality (Pico 4, WebXR)

```sh
npm run dev:vr
```

This serves the app over HTTPS on your network and prints the address to open in the Pico's browser, for example `https://192.168.1.20:5173/`. WebXR only works over HTTPS. The certificate is made on this PC, so the browser warns about it once. Headset and PC must be on the same network, and the port open in the PC's firewall. Then press **Enter VR (Pico 4 / WebXR)**.

First you set your stance. Look at the panel, stand as you would on the board and press a trigger. Hold still for five seconds.

| | Lean your body (default) | Sticks and triggers |
| --- | --- | --- |
| Edge | Lean over your toes or heels | Left stick sideways |
| Weight to nose or tail | Shift along the board | Left stick forward or back |
| Crouch, pop | Bend your knees, stand up quickly | Right stick back or left trigger; right trigger or A |
| More edge from the hips | Hold your hands back out over the edge | Grips |

Which foot leads is taken from your hands. **Y** opens the menu, **X** fast-forwards the lift, and **B** held for half a second goes back to the top. Tracked hands can work the menu with a pinch. A waist tracker is used if the browser shares one.

Speed, edge angle against the angle that would balance, carve purity and slope are on the watch strapped to your left sleeve. Its small lamp is green while the headset keeps up. Your arms follow the controllers, and return to riding by themselves if you put a controller down. "Goggle display" in the menu adds a bar low in your view.

**Comfort.** The view never tilts or pitches by itself, on slopes, in turns or in falls. A fall also stops all turning and darkens the edges. "Yaw follow: Free head" stops the world turning with the board. "Comfort vignette" sets how dark the edges get at speed.

**Speed.** VR draws a lighter version: fewer detailed riders and trees, terrain in three levels of detail and two shadow squares instead of three. When the lamp on the watch turns amber it also shows the frame rate. If it stays amber, lower the resolution or the traffic in the menu. Resolution applies the next time you enter VR.

**Without a headset.** `npm run dev` and open `http://localhost:5173/?xr=emulate`. An emulated headset is then available as `__xr` in the console.

On the flat screen, **V** cycles to First Person. Drag to look round or down at the board.

## The resort

"Resort flow" in the menu picks between two ways to ride:

- **Full Lift Loop:** push through the ticket gate, ride the chairlift, get off on one foot, strap in, ride down, and glide back into the corral.
- **Quick Drop-In Drill:** start at the top, with a report at the bottom.

R drops you at the top in either mode.

| Where | What to do |
| --- | --- |
| Corral | Tap W to kick (webcam: drive your weight forward or push up from the knee). Wait for a chair to pass, then push to the red line. |
| Chair | Tab runs the lift at 8×, Enter skips to the unload ramp. Drag, use the arrow keys or turn your head to look around. T opens the report on your last run. |
| Unload ramp | Your back foot is loose. Stay under 12° of edge, keep your shoulders still and hold S to slow down. |

The lifts follow OpenStreetMap lines over the real terrain. Joshi Kokutai and Riesen Slalom need two lifts, and the app cuts from the top of the first to the bottom of the second. Imported terrain has no lifts.

### Other riders

About 35 skiers and snowboarders share the slope (the menu also offers none, 120 or 250). Each has a skill from first day out to expert, and it sets their speed, line, stance and how they cope with rough snow:

- **Novices** snowplough or slide down on their heels, arms out, and fall when ice or a pile catches them.
- **Intermediates** link steady turns and plant their poles.
- **Experts** carve hard, reach for the snow and pop off bumps.

A fall runs its course: tumble, slide, sit up, catch breath, push up, dust off, ride on. Some groups sit at the edge or below a roller. Riders turn away from people downhill of them and do not look behind. You can hear them coming up behind you.

- **Within 1.2 m at speed:** a close call.
- **Contact below 4.5 m/s:** a knock. Low and balanced, you ride it out; stiff or leaning too far, you wash out or fall.
- **Contact above that:** you both go down.

The report scores this as Mountain Etiquette, from 100. Close calls cost 8, bumps 18 and crashes 30, and clean passes earn back up to 20. Being hit from behind costs nothing. "Empty slope" in the menu turns everyone off.

## Snow conditions

Pick "Snow" next to the run, or add `?slope=fresh|chop|mogul|storm`.

| Condition | What you ride |
| --- | --- |
| Fresh corduroy | Smooth, firm and even |
| Afternoon chop (default) | Piles up to a third of a metre where people turn, scraped ice on steeper pitches |
| Moguls | Bumps up to 0.7 m along the edges and on the steeps, icy troughs between them |
| Heavy crud | Deep, uneven, tracked-out snow with wind-scoured crests |

Ice lies in long streaks down the run, mostly on steeper pitches, where people brake and where traffic has scraped the snow. It is barely darker than snow; look for the shine. **Bend your legs in the rough:** relaxed knees soak bumps up, locked ones launch the board and break the edge loose. On ice the board chatters, ruts pull at the nose, and crud slows you down. Traffic wears the snow too: skids scrape it toward ice and push up small ridges.

The bumps come from `src/terrain/micro.ts`, which the solver and the snow mesh near you both read. `reliefMap.ts` repeats it in GLSL for the distance and `micro.blood` for the simulation; change all three together.

## How the carving works

The edge angle is split into **lean** (your body's line to the edge) and **angulation** (extra tilt from ankles, knees and hips). The sidecut carves `R = C cos(lean + angulation)`, and the force of that arc has to match your lean. The solver works this out at 120 Hz on the real slope. [`physics-upgrade-plan.md`](physics-upgrade-plan.md) has the equations.

On the gauge:

- **White marker:** the edge angle at which leaning alone balances at your speed. Past it, you need angulation.
- **Yellow marker, "too fast to balance":** the sidecut cannot hold a clean arc at this speed. On level snow this starts around 30 km/h on the Park Twin, 37 on the Deep Carve and 40 on the Race Pro, and it shifts with the slope. Finish turns across the hill.
- **Effective g:** gravity plus your own pumping. Extending or retracting quickly loads the edge, then unloads it. Overdoing it costs balance. A low stance does not press harder; it makes you harder to knock over.

Riding changes the snow. Skids scrape it down to a harder, slicker surface, tracks pack powder, and firm runs have grey-blue icy patches that hold less.

### Boards

| Board | Sidecut | Flex | Feel |
| --- | --- | --- | --- |
| Park Twin 156 | 7.8 m | 4 | Tight turns, quick edge to edge, least hold |
| Akakan All-Mountain 161 | 8.8 m | 6 | Easy everywhere |
| Myoko Deep Carve 168 | 11.5 m | 8 | Long, calm carves (default) |
| Alpine Race Pro 178 | 13.5 m | 9.5 | Wide fast arcs, most hold, slowest to roll over |
| Japow Swallowtail 162 | 8.4 m | 6 | Floats in deep snow |

**B** opens the board workshop, where you can change any of them or start your own. The graphs show the arc and lean a design needs at each speed, next to the board you ride now. Length and shape set how much edge touches the snow, camber sets grip and rebound, stiffness calms the edge on ice, and a narrow waist with flat binding angles makes the boots drag sooner. Designs are kept in the browser and can be exported as files.

## When it lets go

The banner and the report name the cause.

- **Inside fall:** leaning further than the turn's force can hold, or tipping past about 68° (heel) or 70° (toe) so the boots drag.
- **Outside skid:** too fast for the lean you have, or more force than the snow can take. The board drifts wide and scrubs speed.
- **Counter-rotation and waist-break washouts:** posture breaking the edge loose.
- **Edge catch:** switching to the other edge while the board is still sliding sideways. Flatten the board first.
- **Buried nose:** weight far forward at speed in powder.
- **Webcam:** your body moves past what your feet can hold, a foot steps out, or you drop to the floor. Stand in your neutral stance to get back up.

The gauge outline turns red before you go. The marker under your feet in the webcam panel shows how close your body is to its limit. Tuning lives in `src/physics/carveModel.ts`, `updateBalance` (`src/physics/CarvingPhysics.ts`) and the constants above `PostureAnalyzer` (`src/input/biomechanics.ts`).

## Replay

"Watch replay" in the report rides your recorded input again through the solver, up to the first 15 minutes of a run. Lifts and other riders are replayed too. Bars mark where something let go, and diamonds mark contact with another rider: orange if you stayed up, red if you fell. "Go to" jumps to each lift, unload and drop-in. Space pauses, the arrow keys jump 3 seconds, 1 to 4 set the speed (down to a tenth), V changes the camera and Esc returns to the report. In the lift loop, each trip down gets its own replay, and closing it puts you back on the lift where you left off.

## Layout

| Path | Contents |
| --- | --- |
| `src/physics` | 120 Hz carving model, boards, failure causes, replay, collisions |
| `src/snow` | Snow grid shared by the solver and the snow shader |
| `src/input` | Keyboard, pose worker, One-Euro filter, posture analysis, legs seen by a phone |
| `src/phone`, `phone-cam.html` | The phone's camera page, and the host's end of the link |
| `vite-plugin-lan-signal.ts` | Pairs phone and simulator inside Vite's own server |
| `src/terrain` | DEM sampling, grooming, run splines, fallback terrain, import |
| `src/resorts`, `public/resorts` | Resort catalog, search, and height data for whole resorts |
| `src/resort` | Lifts, stations, the lift loop, and the combined 120 Hz simulation |
| `src/traffic` | Other riders: types, steering, right of way |
| `src/render` | Three.js scene. `atmosphere.ts` sky and haze, `cascades.ts` shadows, `reliefMap.ts` and `snowMaterial.ts` snow, `riderMesh.ts`, `figure.ts` and `Crowd.ts` other riders, `Avatar.ts` you |
| `src/audio` | Web Audio edge synth |
| `src/xr` | Headset session, body-lean and controller input, haptics, wrist and menu panels |
| `src/board`, `src/render/Studio.ts` | Board designs, what they do to the ride, and the workshop |
| `src/rendering` | Renderer choice, skies, picture quality, post-processing, snow and spray shaders |
| `src/demo`, `scripts/demo` | The scripted tour, and the recorder that films it |
| `assets/sculta`, `scripts/assets` | Models as Sculta scripts, and their build |
| `src/drills`, `src/ui` | Training modes, telemetry, HUD, menus, report |
| `scripts` | GSI tile baker, OSM helper, pose model setup |

## Models and the demo film

```sh
npm run build:assets             # assets/sculta -> public/assets/models, with lint and preview pictures
npm run build:assets -- tower    # only models whose name contains "tower"
npm run record:demo              # artifacts/demo-showcase.mp4, a contact sheet and a report
npm run record:demo -- snow      # film one shot again (workshop, gear, snow, boards, traffic)
```

The recorder needs ffmpeg and Chrome or Chromium with WebGPU. It first times one live run, then films frame by frame. The film is therefore always smooth, and only the live run says anything about speed. `?demo=1` plays the same tour in your browser.

Models are built with Sculta 0.5.1 (GPL-3.0-or-later), a development tool that is not part of the app.

For development, `?demo` lets a scripted rider take over from the keyboard, and `?inspect` exposes `window.__app` in production builds. `?seed=5` fixes the traffic, so two runs meet the same people.

## Data credits

- Elevation: Source: Geospatial Information Authority of Japan / 国土地理院 (DEM5A, DEM5B, DEM10B), processed into local height grids. Aerial photographs: the same agency's seamless photo tiles (全国最新写真).
- Pistes and lifts: © OpenStreetMap contributors, ODbL. The resort catalog comes from OpenSkiMap / OpenSkiData, under the same licence.
- Pose tracking: MediaPipe Pose Landmarker, Apache 2.0.
