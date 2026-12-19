// ============================================================================
// AeE 654 - 4-STROKE ENGINE CONTROLLER (80 RPM START + KICKSTART + 1:1 HALL)
// ============================================================================
// Pin 2  : Hall Effect Sensor OUT (1:1 trigger on every camshaft magnet pass)
// Pin 4  : #4 Peristaltic Oil Pump MOSFET Gate (100Hz Software PWM)
// Pin 5  : #2 Crankshaft DC Motor MOSFET Gate (Hardware PWM + Auto-PID)
// Pin 9  : RGB LED - Red Channel
// Pin 10 : RGB LED - Green Channel
// Pin 11 : RGB LED - Blue Channel
// ============================================================================

const int HALL_PIN      = 2;
const int PUMP_PIN      = 4;
const int MOTOR_PIN     = 5;
const int LED_RED_PIN   = 9;
const int LED_GREEN_PIN = 10;
const int LED_BLUE_PIN  = 11;

// Set to true only if your RGB LED longest leg goes to 5V (Common Anode)
const bool COMMON_ANODE = false;

// --- 80 RPM START / MINIMUM FLOOR SETTINGS ---
const float MIN_TARGET_RPM       = 80.0;  // Floor for any nonzero R:<rpm> command
const float DEFAULT_START_RPM    = 80.0;  // Used when AUTO_START_ON_BOOT is true
const bool  AUTO_START_ON_BOOT   = false; // true = spin at 80 RPM immediately on power-up

// --- TUNE THESE FROM YOUR MANUAL SLIDER TEST ---
const int MIN_RUN_PWM            = 90;    // Lowest PWM that keeps engine turning steadily
const int KICKSTART_PWM          = 200;   // High-torque start pulse to break stiction
const unsigned long KICKSTART_MS = 250;   // Kickstart duration (try 150-400ms)

// 1 magnet on camshaft: 2.0 reports CRANKSHAFT RPM, 1.0 reports CAMSHAFT RPM
const float REVS_PER_PULSE = 2.0;

// Soft-Start / Soft-Stop Ramp Variables
float currentMotorPwm = 0.0;
int targetMotorPwm    = 0;

float currentPumpPwm  = 0.0;
int targetPumpPwm     = 0;

const unsigned long RAMP_INTERVAL_MS = 15;
unsigned long lastRampMillis = 0;

// Kickstart State
bool kickstartActive = false;
unsigned long kickstartStartMillis = 0;

// Auto-PID RPM Lock Variables
bool autoRpmMode     = false;
float targetRpm      = 0.0;
float currentLiveRpm = 0.0;
float integralError  = 0.0;

// Stronger gains for faster low-RPM lock
const float Kp = 0.85;
const float Ki = 0.25;
const unsigned long PID_INTERVAL_MS = 100;
unsigned long lastPidMillis = 0;

// 100Hz Software PWM for Pin 4 Peristaltic Pump
const unsigned long SOFT_PWM_PERIOD_US = 10000;
unsigned long softPwmStartMicros = 0;
bool pumpPinState = false;

// Hall Effect 1:1 Interrupt Telemetry
volatile bool pulseDetected = false;
volatile unsigned long lastInterruptMicros = 0;
unsigned long lastPulseMillis = 0;
bool firstPulseReceived = false;
const unsigned long STALL_TIMEOUT_MS = 5000; // 80 crank RPM = 1.5s per cam rev; >5s means stalled

// Sensor-Only Non-Blocking RGB Strobe
unsigned long flashStartMillis = 0;
bool isFlashing = false;
const unsigned long FLASH_DURATION_MS = 30;

String serialBuffer = "";

void onCamshaftPass() {
  unsigned long nowMicros = micros();
  if (nowMicros - lastInterruptMicros > 5000) {
    lastInterruptMicros = nowMicros;
    pulseDetected = true;
  }
}

void setup() {
  Serial.begin(115200);

  pinMode(HALL_PIN, INPUT_PULLUP);
  pinMode(PUMP_PIN, OUTPUT);
  pinMode(MOTOR_PIN, OUTPUT);
  pinMode(LED_RED_PIN, OUTPUT);
  pinMode(LED_GREEN_PIN, OUTPUT);
  pinMode(LED_BLUE_PIN, OUTPUT);

  analogWrite(MOTOR_PIN, 0);
  digitalWrite(PUMP_PIN, LOW);
  setRgbColor(0, 0, 0);

  attachInterrupt(digitalPinToInterrupt(HALL_PIN), onCamshaftPass, FALLING);
  lastPulseMillis = millis();

  if (AUTO_START_ON_BOOT) {
    startRpmMode(DEFAULT_START_RPM);
  }
}

void loop() {
  unsigned long nowMillis = millis();
  unsigned long nowMicros = micros();

  // 1. Read USB Serial Commands from HTML Website Dashboard
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') {
      if (serialBuffer.length() > 0) {
        parseCommand(serialBuffer);
        serialBuffer = "";
      }
    } else {
      serialBuffer += c;
    }
  }

  // 2. Stall / Zero-RPM Decay
  if (nowMillis - lastPulseMillis > STALL_TIMEOUT_MS) {
    currentLiveRpm = 0.0;
    firstPulseReceived = false;
  }

  // 3. Kickstart Timeout & Closed-Loop Auto-PID Controller
  if (kickstartActive) {
    analogWrite(MOTOR_PIN, KICKSTART_PWM);
    if (nowMillis - kickstartStartMillis >= KICKSTART_MS) {
      kickstartActive = false;
      currentMotorPwm = (float)MIN_RUN_PWM;
      targetMotorPwm  = MIN_RUN_PWM;
      integralError   = 0.0;
      lastPidMillis   = nowMillis;
    }
  } else if (autoRpmMode && targetRpm > 0 && (nowMillis - lastPidMillis >= PID_INTERVAL_MS)) {
    lastPidMillis = nowMillis;

    float error = targetRpm - currentLiveRpm;
    integralError += error * (PID_INTERVAL_MS / 1000.0);
    float maxIntegral = (255.0 - MIN_RUN_PWM) / Ki;
    integralError = constrain(integralError, 0.0, maxIntegral);

    float pidOutput = (float)MIN_RUN_PWM + (Kp * error) + (Ki * integralError);
    targetMotorPwm = constrain((int)pidOutput, MIN_RUN_PWM, 255);
  }

  // 4. Smooth Soft-Start / Soft-Stop Ramp Engine
  if (nowMillis - lastRampMillis >= RAMP_INTERVAL_MS) {
    lastRampMillis = nowMillis;

    // #2 Crankshaft DC Motor (Pin 5) - skipped during active kickstart pulse
    if (!kickstartActive) {
      if ((int)currentMotorPwm < targetMotorPwm) {
        currentMotorPwm += 1.0;
        if (currentMotorPwm > targetMotorPwm) currentMotorPwm = targetMotorPwm;
      } else if ((int)currentMotorPwm > targetMotorPwm) {
        currentMotorPwm -= 1.0;
        if (currentMotorPwm < targetMotorPwm) currentMotorPwm = targetMotorPwm;
      }
      analogWrite(MOTOR_PIN, constrain((int)currentMotorPwm, 0, 255));
    }

    // #4 Peristaltic Oil Pump (Pin 4)
    if ((int)currentPumpPwm < targetPumpPwm) {
      currentPumpPwm += 1.0;
      if (currentPumpPwm > targetPumpPwm) currentPumpPwm = targetPumpPwm;
    } else if ((int)currentPumpPwm > targetPumpPwm) {
      currentPumpPwm -= 1.0;
      if (currentPumpPwm < targetPumpPwm) currentPumpPwm = targetPumpPwm;
    }
  }

  // 5. 100Hz Software PWM Generator for Pin 4 Peristaltic Pump
  int activePumpPwm = constrain((int)currentPumpPwm, 0, 255);
  if (activePumpPwm <= 0) {
    if (pumpPinState) {
      digitalWrite(PUMP_PIN, LOW);
      pumpPinState = false;
    }
  } else if (activePumpPwm >= 255) {
    if (!pumpPinState) {
      digitalWrite(PUMP_PIN, HIGH);
      pumpPinState = true;
    }
  } else {
    unsigned long elapsedUs = nowMicros - softPwmStartMicros;
    if (elapsedUs >= SOFT_PWM_PERIOD_US) {
      softPwmStartMicros = nowMicros;
      elapsedUs = 0;
    }
    unsigned long dutyCycleUs = ((unsigned long)activePumpPwm * SOFT_PWM_PERIOD_US) / 255UL;
    if (elapsedUs < dutyCycleUs && !pumpPinState) {
      digitalWrite(PUMP_PIN, HIGH);
      pumpPinState = true;
    } else if (elapsedUs >= dutyCycleUs && pumpPinState) {
      digitalWrite(PUMP_PIN, LOW);
      pumpPinState = false;
    }
  }

  // 6. Hall Effect 1:1 Telemetry & Sensor-Only RGB Strobe
  if (pulseDetected) {
    noInterrupts();
    pulseDetected = false;
    interrupts();

    if (!firstPulseReceived) {
      firstPulseReceived = true;
      lastPulseMillis = nowMillis;
    } else {
      unsigned long dtMs = nowMillis - lastPulseMillis;
      lastPulseMillis = nowMillis;

      if (dtMs > 0) {
        currentLiveRpm = (REVS_PER_PULSE * 60000.0) / (float)dtMs;
        Serial.println(currentLiveRpm, 0);
      }
    }

    setRgbColor(180, 0, 255);
    isFlashing = true;
    flashStartMillis = nowMillis;
  }

  // 7. Turn Off RGB Strobe After 30ms (Non-Blocking)
  if (isFlashing && (nowMillis - flashStartMillis >= FLASH_DURATION_MS)) {
    isFlashing = false;
    setRgbColor(0, 0, 0);
  }
}

void startRpmMode(float rpm) {
  // Clamp any active preset below 80 RPM up to 80 RPM
  if (rpm < MIN_TARGET_RPM) {
    rpm = MIN_TARGET_RPM;
  }

  bool startingFromLow = (currentLiveRpm < 5.0 && currentMotorPwm < MIN_RUN_PWM);
  autoRpmMode = true;
  targetRpm   = rpm;

  if (startingFromLow) {
    kickstartActive      = true;
    kickstartStartMillis = millis();
    analogWrite(MOTOR_PIN, KICKSTART_PWM);
  } else {
    kickstartActive = false;
    integralError   = max(0.0f, currentMotorPwm - (float)MIN_RUN_PWM) / Ki;
  }
}

void parseCommand(String cmd) {
  cmd.trim();
  if (cmd == "STOP" || cmd == "0") {
    if (kickstartActive) {
      kickstartActive = false;
      analogWrite(MOTOR_PIN, 0);
    }
    autoRpmMode    = false;
    targetRpm      = 0.0;
    targetMotorPwm = 0;
    targetPumpPwm  = 0;
    integralError  = 0.0;
  } else if (cmd.startsWith("R:")) {
    float rpm = cmd.substring(2).toFloat();
    if (rpm <= 0) {
      if (kickstartActive) {
        kickstartActive = false;
        analogWrite(MOTOR_PIN, 0);
      }
      autoRpmMode    = false;
      targetRpm      = 0.0;
      targetMotorPwm = 0;
      integralError  = 0.0;
    } else {
      startRpmMode(rpm);
    }
  } else if (cmd.startsWith("M:")) {
    autoRpmMode     = false;
    kickstartActive = false;
    targetRpm       = 0.0;
    targetMotorPwm  = constrain(cmd.substring(2).toInt(), 0, 255);
  } else if (cmd.startsWith("P:")) {
    targetPumpPwm = constrain(cmd.substring(2).toInt(), 0, 255);
  }
}

void setRgbColor(int r, int g, int b) {
  if (COMMON_ANODE) {
    r = 255 - r;
    g = 255 - g;
    b = 255 - b;
  }
  analogWrite(LED_RED_PIN, r);
  analogWrite(LED_GREEN_PIN, g);
  analogWrite(LED_BLUE_PIN, b);
}
