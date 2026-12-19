(() => {
  'use strict';

  const BAUD_RATE = 115200;
  const MIN_PID_RPM = 80;
  const STALL_RESET_MS = 5500; // Matches Arduino 5s stall timeout

  let port = null;
  let writer = null;
  let reader = null;
  let isClosing = false;

  // Target vs simulated live ramp tracking
  let targetMotorPwm = 0;
  let liveMotorPwm = 0;
  let isAutoPidActive = false;
  let activePidTargetRpm = 0;

  let targetPumpPwm = 0;
  let livePumpPwm = 0;
  let defaultPumpPresetPwm = 210;

  // Pump Automation Timers
  let pumpCountdownIntervalId = null;
  let pumpSecondsLeft = 0;
  let pumpCyclePhase = '';

  // Telemetry state
  let lastTriggerTime = null;
  let lastCrankRpm = 0;
  let telemetryLogs = [];
  let sparkTimeoutId = null;

  // DOM Elements
  const compatBanner = document.getElementById('compatBanner');
  const connectBtn = document.getElementById('connectBtn');
  const masterStopBtn = document.getElementById('masterStopBtn');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');

  const motorSlider = document.getElementById('motorSlider');
  const motorSliderLabel = document.getElementById('motorSliderLabel');
  const motorRampLeftLabel = document.getElementById('motorRampLeftLabel');
  const motorLiveRampText = document.getElementById('motorLiveRampText');
  const motorRampBar = document.getElementById('motorRampBar');
  const motorStopBtn = document.getElementById('motorStopBtn');
  const motorPresetBtns = document.querySelectorAll('.motor-preset');

  const pumpSlider = document.getElementById('pumpSlider');
  const pumpSliderLabel = document.getElementById('pumpSliderLabel');
  const pumpLiveRampText = document.getElementById('pumpLiveRampText');
  const pumpRampBar = document.getElementById('pumpRampBar');
  const pump30sBtn = document.getElementById('pump30sBtn');
  const pump30sSub = document.getElementById('pump30sSub');
  const pumpCycleBtn = document.getElementById('pumpCycleBtn');
  const pumpCycleSub = document.getElementById('pumpCycleSub');
  const pumpStopBtn = document.getElementById('pumpStopBtn');

  const sparkDot = document.getElementById('sparkDot');
  const crankRpmVal = document.getElementById('crankRpmVal');
  const camRpmVal = document.getElementById('camRpmVal');
  const deltaRpmVal = document.getElementById('deltaRpmVal');
  const sampleCount = document.getElementById('sampleCount');
  const telemetryTableBody = document.getElementById('telemetryTableBody');
  const clearLogBtn = document.getElementById('clearLogBtn');
  const exportCsvBtn = document.getElementById('exportCsvBtn');

  // Check Web Serial & HTTPS availability on load
  function checkBrowserCompatibility() {
    if (!window.isSecureContext) {
      compatBanner.textContent =
        'Web Serial requires HTTPS (like GitHub Pages) or localhost. Open this site over https:// to connect via USB.';
      compatBanner.classList.remove('hidden');
    } else if (!('serial' in navigator)) {
      compatBanner.textContent =
        'Your current browser does not support Web Serial USB. Please open this page in Google Chrome, Microsoft Edge, or Brave on desktop.';
      compatBanner.classList.remove('hidden');
    }
  }
  checkBrowserCompatibility();

  // Visual Soft-Ramp UI Loop (every 15ms)
  setInterval(() => {
    if (liveMotorPwm < targetMotorPwm) liveMotorPwm++;
    else if (liveMotorPwm > targetMotorPwm) liveMotorPwm--;

    if (livePumpPwm < targetPumpPwm) livePumpPwm++;
    else if (livePumpPwm > targetPumpPwm) livePumpPwm--;

    if (isAutoPidActive) {
      motorRampLeftLabel.textContent = 'Closed-Loop Controller:';
      motorRampBar.classList.add('pid-mode');
      const pidPct = Math.min(100, Math.round((activePidTargetRpm / 130) * 100));
      motorRampBar.style.width = pidPct + '%';
      motorLiveRampText.textContent = `Auto-PID Active (${activePidTargetRpm} RPM Target)`;
    } else {
      motorRampLeftLabel.textContent = 'Manual Soft-Ramp Output:';
      motorRampBar.classList.remove('pid-mode');
      const mPct = Math.round((liveMotorPwm / 255) * 100);
      motorRampBar.style.width = mPct + '%';
      motorLiveRampText.textContent =
        liveMotorPwm === targetMotorPwm
          ? `${mPct}% (${liveMotorPwm === 0 ? 'Stopped' : 'Steady'})`
          : `${mPct}% (Ramping...)`;
    }

    const pPct = Math.round((livePumpPwm / 255) * 100);
    pumpRampBar.style.width = pPct + '%';
    pumpLiveRampText.textContent =
      livePumpPwm === targetPumpPwm
        ? `${pPct}% (${livePumpPwm === 0 ? 'Stopped' : 'Steady'})`
        : `${pPct}% (Ramping...)`;
  }, 15);

  // Zero live KPI display when engine has stalled/stopped for >5.5s
  setInterval(() => {
    if (port && lastTriggerTime && (performance.now() - lastTriggerTime > STALL_RESET_MS)) {
      if (crankRpmVal.textContent !== '0') {
        crankRpmVal.textContent = '0';
        camRpmVal.textContent = '0';
        deltaRpmVal.textContent = '0';
        lastCrankRpm = 0;
      }
    }
  }, 500);

  async function sendUsbCommand(cmd) {
    if (!writer) return;
    try {
      const encoded = new TextEncoder().encode(cmd + '
');
      await writer.write(encoded);
    } catch (e) {
      console.error('USB write error:', e);
    }
  }

  // ==========================================
  // MOTOR CONTROLS (Pin 5: Manual PWM & Auto-PID)
  // ==========================================

  function setMotorManualPwm(pwm) {
    isAutoPidActive = false;
    activePidTargetRpm = 0;
    targetMotorPwm = Math.max(0, Math.min(255, parseInt(pwm, 10) || 0));
    motorSlider.value = targetMotorPwm;
    const pct = Math.round((targetMotorPwm / 255) * 100);
    motorSliderLabel.textContent =
      targetMotorPwm === 0 ? '0% (0 PWM)' : `MANUAL OVERRIDE: ${pct}% (${targetMotorPwm} PWM)`;
    sendUsbCommand(`M:${targetMotorPwm}`);
  }

  function setMotorAutoRpm(rpm) {
    const parsedRpm = Math.max(MIN_PID_RPM, parseInt(rpm, 10) || MIN_PID_RPM);
    isAutoPidActive = true;
    activePidTargetRpm = parsedRpm;
    motorSliderLabel.textContent = `AUTO-PID LOCK: ${parsedRpm} RPM`;
    sendUsbCommand(`R:${parsedRpm}`);
  }

  motorSlider.addEventListener('input', () => {
    motorPresetBtns.forEach(b => b.classList.remove('active'));
    setMotorManualPwm(motorSlider.value);
  });

  motorPresetBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      motorPresetBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const rpm = btn.getAttribute('data-rpm');
      setMotorAutoRpm(rpm);
    });
  });

  motorStopBtn.addEventListener('click', () => {
    motorPresetBtns.forEach(b => b.classList.remove('active'));
    setMotorManualPwm(0);
  });

  // ==========================================
  // PUMP CONTROLS (Pin 4: 100Hz Soft PWM)
  // ==========================================

  function setPumpTarget(pwm) {
    targetPumpPwm = Math.max(0, Math.min(255, parseInt(pwm, 10) || 0));
    pumpSlider.value = targetPumpPwm;
    const pct = Math.round((targetPumpPwm / 255) * 100);
    pumpSliderLabel.textContent = `${pct}% (${targetPumpPwm} PWM)`;
    sendUsbCommand(`P:${targetPumpPwm}`);
  }

  function clearPumpTimers() {
    if (pumpCountdownIntervalId) clearInterval(pumpCountdownIntervalId);
    pumpCountdownIntervalId = null;
    pump30sBtn.classList.remove('active');
    pumpCycleBtn.classList.remove('active');
    pump30sSub.textContent = 'One-Shot Prime';
    pumpCycleSub.textContent = 'Auto Lube Loop';
  }

  pumpSlider.addEventListener('input', () => {
    clearPumpTimers();
    const val = parseInt(pumpSlider.value, 10);
    if (val > 40) defaultPumpPresetPwm = val;
    setPumpTarget(val);
  });

  pump30sBtn.addEventListener('click', () => {
    clearPumpTimers();
    pump30sBtn.classList.add('active');
    pumpSecondsLeft = 30;
    setPumpTarget(defaultPumpPresetPwm);
    pump30sSub.textContent = `${pumpSecondsLeft}s left...`;

    pumpCountdownIntervalId = setInterval(() => {
      pumpSecondsLeft--;
      if (pumpSecondsLeft > 0) {
        pump30sSub.textContent = `${pumpSecondsLeft}s left...`;
      } else {
        clearPumpTimers();
        setPumpTarget(0);
      }
    }, 1000);
  });

  pumpCycleBtn.addEventListener('click', () => {
    clearPumpTimers();
    pumpCycleBtn.classList.add('active');

    function startOneMinuteCycle() {
      pumpCyclePhase = 'PUMPING';
      pumpSecondsLeft = 5;
      setPumpTarget(defaultPumpPresetPwm);
      pumpCycleSub.textContent = `Pumping (${pumpSecondsLeft}s)`;
    }

    startOneMinuteCycle();

    pumpCountdownIntervalId = setInterval(() => {
      pumpSecondsLeft--;
      if (pumpCyclePhase === 'PUMPING') {
        if (pumpSecondsLeft > 0) {
          pumpCycleSub.textContent = `Pumping (${pumpSecondsLeft}s)`;
        } else {
          pumpCyclePhase = 'WAITING';
          pumpSecondsLeft = 55;
          setPumpTarget(0);
          pumpCycleSub.textContent = `Next in ${pumpSecondsLeft}s`;
        }
      } else {
        if (pumpSecondsLeft > 0) {
          pumpCycleSub.textContent = `Next in ${pumpSecondsLeft}s`;
        } else {
          startOneMinuteCycle();
        }
      }
    }, 1000);
  });

  pumpStopBtn.addEventListener('click', () => {
    clearPumpTimers();
    setPumpTarget(0);
  });

  masterStopBtn.addEventListener('click', () => {
    clearPumpTimers();
    motorPresetBtns.forEach(b => b.classList.remove('active'));
    setMotorManualPwm(0);
    setPumpTarget(0);
    sendUsbCommand('STOP');
  });

  // ==========================================
  // USB & WEB SERIAL LOGIC (115200 BAUD)
  // ==========================================

  function setControlsEnabled(enabled) {
    masterStopBtn.disabled = !enabled;
    motorSlider.disabled = !enabled;
    motorStopBtn.disabled = !enabled;
    motorPresetBtns.forEach(b => (b.disabled = !enabled));
    pumpSlider.disabled = !enabled;
    pump30sBtn.disabled = !enabled;
    pumpCycleBtn.disabled = !enabled;
    pumpStopBtn.disabled = !enabled;
  }

  function resetUiToDisconnected() {
    clearPumpTimers();
    motorPresetBtns.forEach(b => b.classList.remove('active'));
    isAutoPidActive = false;
    activePidTargetRpm = 0;
    targetMotorPwm = 0;
    liveMotorPwm = 0;
    targetPumpPwm = 0;
    livePumpPwm = 0;
    motorSlider.value = 0;
    pumpSlider.value = 0;
    motorSliderLabel.textContent = '0% (0 PWM)';
    pumpSliderLabel.textContent = '0% (0 PWM)';
    setControlsEnabled(false);
    statusDot.classList.remove('connected');
    statusText.textContent = 'USB Disconnected';
    connectBtn.textContent = 'Connect USB';
  }

  if ('serial' in navigator) {
    navigator.serial.addEventListener('disconnect', (event) => {
      if (port && event.target === port) {
        port = null;
        writer = null;
        reader = null;
        resetUiToDisconnected();
      }
    });
  }

  connectBtn.addEventListener('click', async () => {
    if (port) {
      await disconnectUsb();
      return;
    }

    if (!('serial' in navigator)) {
      alert('Web Serial API is not supported in this browser. Please use Chrome, Edge, or Brave on desktop.');
      return;
    }

    try {
      port = await navigator.serial.requestPort();
      await port.open({ baudRate: BAUD_RATE });

      isClosing = false;
      writer = port.writable.getWriter();
      statusDot.classList.add('connected');
      statusText.textContent = 'USB Connected (115200)';
      connectBtn.textContent = 'Disconnect USB';
      setControlsEnabled(true);
      lastTriggerTime = null;

      readSerialLoop();
    } catch (err) {
      if (err && err.name !== 'NotFoundError') {
        console.error('USB Connection error:', err);
        alert('Could not open COM port. Close Arduino Serial Monitor and try again.');
      }
      port = null;
    }
  });

  async function disconnectUsb() {
    isClosing = true;
    clearPumpTimers();
    await sendUsbCommand('STOP');
    try {
      if (reader) {
        await reader.cancel();
      }
    } catch (e) {
      console.error('Reader cancel error:', e);
    }
    try {
      if (writer) {
        writer.releaseLock();
      }
    } catch (e) {
      console.error('Writer release error:', e);
    }
    try {
      if (port) {
        await port.close();
      }
    } catch (e) {
      console.error('Port close error:', e);
    }
    port = null;
    writer = null;
    reader = null;
    resetUiToDisconnected();
  }

  async function readSerialLoop() {
    const decoder = new TextDecoder();
    let buffer = '';

    while (port && port.readable && !isClosing) {
      reader = port.readable.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop();

          for (let line of lines) {
            line = line.trim();
            if (line.length > 0) {
              handleIncomingTelemetry(line);
            }
          }
        }
      } catch (err) {
        if (!isClosing) {
          console.error('Serial read error:', err);
        }
        break;
      } finally {
        try {
          reader.releaseLock();
        } catch (_) {}
        reader = null;
      }
    }
  }

  function triggerSparkIndicator() {
    sparkDot.classList.add('pulse');
    if (sparkTimeoutId) clearTimeout(sparkTimeoutId);
    sparkTimeoutId = setTimeout(() => {
      sparkDot.classList.remove('pulse');
    }, 120);
  }

  function handleIncomingTelemetry(line) {
    const now = performance.now();
    const dtMs = lastTriggerTime ? Math.max(1, Math.round(now - lastTriggerTime)) : 0;
    lastTriggerTime = now;

    let crankRpm = 0;
    let camRpm = 0;

    const parsedNum = parseFloat(line.replace(/[^\d.-]/g, ''));
    if (!isNaN(parsedNum) && parsedNum > 1) {
      crankRpm = Math.round(parsedNum);
      camRpm = Math.round(crankRpm / 2);
    } else if (dtMs > 0) {
      // Fallback for 1:1 camshaft pass (1 cam rev = 2 crank revs)
      crankRpm = Math.round((2 / (dtMs / 1000)) * 60);
      camRpm = Math.round((1 / (dtMs / 1000)) * 60);
    } else {
      return;
    }

    triggerSparkIndicator();

    const deltaRpm = lastCrankRpm > 0 ? crankRpm - lastCrankRpm : 0;
    lastCrankRpm = crankRpm;

    crankRpmVal.textContent = crankRpm;
    camRpmVal.textContent = camRpm;
    deltaRpmVal.textContent = (deltaRpm > 0 ? '+' : '') + deltaRpm;

    const timestamp = new Date().toLocaleTimeString();
    const index = telemetryLogs.length + 1;
    const displayInterval = dtMs > 0 ? dtMs : Math.round(120000 / Math.max(1, crankRpm));
    telemetryLogs.push({ index, timestamp, dtMs: displayInterval, camRpm, crankRpm, deltaRpm });
    sampleCount.textContent = telemetryLogs.length;

    const row = document.createElement('tr');
    row.innerHTML = `
      <td>${index}</td>
      <td>${timestamp}</td>
      <td>${displayInterval}</td>
      <td>${camRpm}</td>
      <td>${crankRpm}</td>
      <td>${deltaRpm > 0 ? '+' + deltaRpm : deltaRpm}</td>
    `;
    telemetryTableBody.prepend(row);
  }

  clearLogBtn.addEventListener('click', () => {
    telemetryLogs = [];
    telemetryTableBody.innerHTML = '';
    sampleCount.textContent = '0';
    crankRpmVal.textContent = '0';
    camRpmVal.textContent = '0';
    deltaRpmVal.textContent = '0';
    lastCrankRpm = 0;
    lastTriggerTime = null;
  });

  exportCsvBtn.addEventListener('click', () => {
    if (telemetryLogs.length === 0) return alert('No telemetry data to export yet.');
    let csv = 'Sample,Timestamp,Interval_ms,Camshaft_RPM,Crankshaft_RPM,Delta_RPM\n';
    telemetryLogs.forEach(r => {
      csv += `${r.index},${r.timestamp},${r.dtMs},${r.camRpm},${r.crankRpm},${r.deltaRpm}\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `engine_telemetry_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });
})();
