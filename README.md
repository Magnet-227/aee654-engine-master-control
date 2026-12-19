# AeE 654 — 4-Stroke Engine Master Control

Web Serial USB telemetry dashboard and matched Arduino Uno controller firmware for a 3D-printed 4-stroke single-piston engine prototype.

## Repository Structure

```text
.
├── index.html                                    # GitHub Pages entry point (Master Control UI)
├── .nojekyll                                     # Ensures static files deploy directly on GitHub Pages
├── css/
│   └── style.css                                 # Obsidian Black & Gray monochrome theme
├── js/
│   └── app.js                                    # Web Serial (115200 baud), Auto-PID presets, CSV logger
├── arduino/
│   └── EngineMasterControl/
│       └── EngineMasterControl.ino               # Matched Uno firmware (80 RPM start, Kickstart, 1:1 Hall)
└── README.md
```

## Hardware Pinout (Arduino Uno)

| Pin | Function |
| :--- | :--- |
| **Pin 2** | Hall Effect Sensor `OUT` (1:1 camshaft magnet trigger, internal pull-up) |
| **Pin 4** | Peristaltic Oil Pump MOSFET Gate (100Hz software PWM) |
| **Pin 5** | Crankshaft DC Motor MOSFET Gate (hardware PWM + Auto-PID + Kickstart) |
| **Pins 9, 10, 11** | RGB Spark LED (`R = 9`, `G = 10`, `B = 11`, flashes purple on every camshaft pass) |

## Quick Deployment to GitHub Pages

1. Unzip this archive and upload all files/folders (`index.html`, `css/`, `js/`, `arduino/`, `.nojekyll`, `README.md`) to the root of a GitHub repository.
2. In your GitHub repo, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, select **`main`** and **`/ (root)`**, then click **Save**.
4. Open your live `https://<username>.github.io/<repo-name>/` link in **Google Chrome**, **Microsoft Edge**, or **Brave** (desktop).

## Running With the Arduino Uno

1. Open `arduino/EngineMasterControl/EngineMasterControl.ino` in the Arduino IDE and upload it to your **Arduino Uno** (make sure the browser dashboard is disconnected while uploading).
2. Close the Arduino Serial Monitor so the COM port is unlocked.
3. Plug in the **12V motor power supply** and connect the Uno via USB.
4. Open your GitHub Pages link, click **Connect USB**, select your Arduino's COM port (`115200` baud is set automatically), and control the crankshaft motor (**80 / 100 / 130 RPM Auto-PID** or manual slider) and peristaltic oil pump.

## USB Serial Command Protocol (`115200` baud)

| Command | Action |
| :--- | :--- |
| `R:80`, `R:100`, `R:130` | Engage Auto-PID RPM lock (with 250 ms kickstart and 80 RPM minimum floor) |
| `M:0` – `M:255` | Manual Crankshaft DC Motor PWM override |
| `P:0` – `P:255` | Peristaltic Oil Pump PWM speed |
| `STOP` | Soft-stop both motor and oil pump |
