<div align="center">

# Snobo スノボー

**Learn to carve before you reach the snow.**

A snowboard simulator you steer with your own body, on 436 real Japanese ski resorts. It runs in your browser.

<img src="docs/media/hero.webp" alt="A snowboarder linking carved turns down a groomed run" width="100%">

[Start riding](#start-riding) · [What's inside](#whats-inside) · [Guide](docs/guide.md)

</div>

Most snowboard games turn when you press left. Snobo has no steering. You tip the board onto an edge, and its sidecut, your speed and your balance decide the turn, as they do on snow. Lean too far and you sit down. Change edges too early and you catch one.

Stand side-on to a webcam and your lean becomes the board's lean. Or ride with a keyboard, a phone as the camera, or a VR headset.

## Start riding

You need [Node.js](https://nodejs.org) and a current browser. Snobo looks best with WebGPU and falls back to WebGL 2.

```sh
git clone https://github.com/jakeaboganda/snobo.git
cd snobo
npm install
npm run dev
```

Open the address it prints, pick a run, and choose **Ride with keyboard**. **A** and **D** tip the board onto its edges. When that makes sense, [set up a webcam](docs/guide.md#webcam-setup) and stand up.

Camera video is never uploaded. Your body is tracked on your own devices.

## What's inside

### Ski Japan

<img src="docs/media/resorts.jpg" alt="The resort menu with a trail map of Niseko United" width="100%">

Niseko, Hakuba, Nozawa, Zao, Shiga Kogen and 431 more: 4,221 runs and 1,716 lifts, shaped from Japan's official elevation surveys and OpenStreetMap. Search in English or Japanese, click a run on the trail map, and drop in.

Each resort is one whole mountain. Ride off one run onto the next and follow the signs at the forks.

| | |
| --- | --- |
| <img src="docs/media/sign.jpg" alt="A trail sign in Japanese and English at a fork"> | <img src="docs/media/snow-monsters.jpg" alt="Snow-covered trees at Zao Onsen"> |
| Signs at the forks, in Japanese and English | The snow monsters of Zao |

### Physics that teaches

<img src="docs/media/carve.jpg" alt="A carved turn with live edge angle, lean and speed" width="100%">

The ride is worked out 120 times a second. Lean and hip angle count separately, bent knees soak up bumps, and ice lets go sooner than corduroy. A clean carve leaves a pencil line behind you, and a skid leaves a smear.

After each run, a report compares your toe side with your heel side and says what to work on. Then you can watch every fall again at a tenth of the speed.

<img src="docs/media/replay.jpg" alt="Slow-motion replay of a heel-side fall" width="100%">

### A mountain with people on it

| | |
| --- | --- |
| <img src="docs/media/crowd.jpg" alt="Skiers and snowboarders on a busy slope"> | <img src="docs/media/lift.jpg" alt="Two riders on a chairlift above the trees"> |
| Up to 250 skiers and boarders, from first-timers to experts | Ride the chairlift, then get off on one foot |

Beginners snowplough, experts carve, and people fall and get back up. They have right of way when they are below you, so pass with care: bumping into someone can put you both down.

### Look down at your own board

| | |
| --- | --- |
| <img src="docs/media/first-person.jpg" alt="First-person view of the boots and board"> | <img src="docs/media/vr.jpg" alt="VR view with a watch showing speed and edge angle"> |
| First person on any screen | VR, with your speed and edge angle on your wrist |

VR uses WebXR and is designed for the Pico 4. So far it has been tested in an emulated headset only, so reports from real ones are welcome.

### Build your own board

Five boards are ready to ride. In the workshop you can make your own: length, width, sidecut, camber, flex, stance, binding angles and topsheet. The turning radius and lean it will need are drawn as you move the sliders, and the board rides the way you built it. A soft park board turns tightly and lets go early on ice. A stiff race board holds on, in wider arcs.

### And more

- **Four kinds of snow:** fresh corduroy, afternoon chop, moguls and heavy crud
- **Drills:** rhythm gates, garlands and a zero-skid challenge
- **Four skies:** bluebird, golden hour, a Myoko storm, and night skiing under floodlights
- **A phone as the camera:** scan a QR code on the same Wi-Fi, with nothing to install
- **Sound made on the spot:** edges, wind, lift towers, and riders coming up behind you

## Under the hood

The simulation is written in [Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly. A tick with 250 other riders takes about 0.09 ms on the laptop it was built on, out of the 8.3 ms available. Three.js draws the mountain with WebGPU, MediaPipe tracks your body, and TypeScript holds it together.

You don't need the Blood compiler to run or change the rest of the app. The [guide](docs/guide.md) covers controls, webcam, phone and VR setup, hosting, the physics and the code layout.

```sh
npm test             # app and physics tests
npm run bench:sim    # simulation speed
npm run record:demo  # film the scripted tour, and check the film
```

## Credits

- **Elevation:** Geospatial Information Authority of Japan / 国土地理院 (DEM5A, DEM5B, DEM10B), processed into local height grids. Aerial photographs of the surroundings are the same agency's seamless photo tiles.
- **Runs and lifts:** © OpenStreetMap contributors, ODbL, with the resort catalog from OpenSkiMap / OpenSkiData.
- **Models:** lifts, buildings and riding gear are written as [Sculta](https://github.com/wrong-nebula/sculta) scripts in `assets/sculta`. Sculta is GPL-3.0 and is used only as a build tool; none of its code is in the app.
- **Body tracking:** MediaPipe Pose Landmarker, Apache 2.0.

## License

The code is under the [MIT License](LICENSE). The map data in `public/resorts` and `public/terrain` is not: run and lift data stays under the [ODbL](https://opendatacommons.org/licenses/odbl/), and elevation data follows the [GSI terms of use](https://www.gsi.go.jp/ENGLISH/page_e30286.html). Keep the credits above if you reuse either.

Snobo is for practice and fun. It doesn't replace lessons, or a helmet.
