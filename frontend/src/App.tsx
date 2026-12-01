import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, apiUrl, parseJsonResponse } from "./api";
import "./App.css";

type Zone = {
  id: string;
  name: string;
  voltage: number | null;
};

type EventRecord = {
  timestamp: string;
  deviceId: string;
  zones: {
    A: number;
    B: number;
    C: number;
  };
};

const BASELINE_VOLTAGE = 1.65;
const FAULT_THRESHOLD = 0.30;
const STALE_AFTER_MS = 60_000;

const emptyZones: Zone[] = [
  { id: "A", name: "Zone A", voltage: null },
  { id: "B", name: "Zone B", voltage: null },
  { id: "C", name: "Zone C", voltage: null },
];

function isZoneFault(voltage: number | null): boolean {
  if (voltage === null || !Number.isFinite(voltage)) {
    return false;
  }
  // Round to 4 decimal places so 1.35 V and 1.95 V boundaries are exact in IEEE-754 float math.
  const deviation =
    Math.round(Math.abs(voltage - BASELINE_VOLTAGE) * 10000) / 10000;
  return deviation > FAULT_THRESHOLD;
}

function getLatestByTimestamp(events: EventRecord[]): EventRecord | null {
  if (events.length === 0) {
    return null;
  }
  return events[events.length - 1];
}

function selectLatestEvent(
  events: EventRecord[],
  preferDemo: boolean
): EventRecord | null {
  if (events.length === 0) {
    return null;
  }

  const hardwareLatest = getLatestByTimestamp(
    events.filter((event) => event.deviceId === "CircuitSentry-Hardware")
  );
  const mokxiLatest = getLatestByTimestamp(
    events.filter((event) => event.deviceId === "CircuitSentry-Mokxi")
  );
  const nonDemoLatest = getLatestByTimestamp(
    events.filter((event) => event.deviceId !== "CircuitSentry-Demo")
  );

  if (preferDemo) {
    const newest = events[events.length - 1];
    if (newest.deviceId === "CircuitSentry-Demo") {
      return newest;
    }
  }

  // Prefer the newest real hardware or Mokxi simulator reading over demo records.
  if (hardwareLatest && mokxiLatest) {
    const hwTime = Date.parse(hardwareLatest.timestamp);
    const mokxiTime = Date.parse(mokxiLatest.timestamp);
    if (Number.isFinite(hwTime) && Number.isFinite(mokxiTime)) {
      return hwTime >= mokxiTime ? hardwareLatest : mokxiLatest;
    }
    return hardwareLatest;
  }

  if (hardwareLatest) {
    return hardwareLatest;
  }

  if (mokxiLatest) {
    return mokxiLatest;
  }

  if (nonDemoLatest) {
    return nonDemoLatest;
  }

  return events[events.length - 1];
}

function App() {
  const [zones, setZones] = useState<Zone[]>(emptyZones);
  const [connected, setConnected] = useState(false);
  const [deviceId, setDeviceId] = useState("NO DATA RECEIVED");
  const [lastUpdate, setLastUpdate] = useState("NO DATA RECEIVED");
  const [lastTimestampMs, setLastTimestampMs] = useState<number | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [message, setMessage] = useState(
    "NO DATA RECEIVED — Waiting for backend readings."
  );

  const isFetchingRef = useRef(false);
  const preferDemoRef = useRef(false);
  const lastLiveTimestampRef = useRef<string | null>(null);

  const hasData = zones.every((zone) => zone.voltage !== null);
  const faultZones = zones.filter((zone) => isZoneFault(zone.voltage));
  const faultCount = faultZones.length;

  const fetchReadings = useCallback(async (force = false) => {
    if (!force && isFetchingRef.current) {
      return;
    }

    isFetchingRef.current = true;
    try {
      const healthResponse = await fetch(apiUrl("/api/health"), {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });

      const healthData = await parseJsonResponse<{ status?: string }>(
        healthResponse,
        "/api/health"
      );

      if (healthData.status !== "ok") {
        throw new Error("Backend health check did not return status ok.");
      }

      setConnected(true);

      const eventsResponse = await fetch(apiUrl("/api/events"), {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });

      const data = await parseJsonResponse<{ events?: EventRecord[] }>(
        eventsResponse,
        "/api/events"
      );

      const events: EventRecord[] = Array.isArray(data.events)
        ? data.events
        : [];

      const newestLiveDevice = events
        .filter(
          (event) =>
            event.deviceId === "CircuitSentry-Hardware" ||
            event.deviceId === "CircuitSentry-Mokxi"
        )
        .pop();

      if (
        newestLiveDevice &&
        newestLiveDevice.timestamp !== lastLiveTimestampRef.current
      ) {
        lastLiveTimestampRef.current = newestLiveDevice.timestamp;
        preferDemoRef.current = false;
      }

      const latest = selectLatestEvent(events, preferDemoRef.current);

      if (!latest) {
        setZones(emptyZones);
        setDeviceId("NO DATA RECEIVED");
        setLastUpdate("NO DATA RECEIVED");
        setLastTimestampMs(null);
        setIsStale(false);
        setMessage(
          "NO DATA RECEIVED — Backend is online, waiting for readings from CircuitSentry-Hardware or CircuitSentry-Mokxi."
        );
        return;
      }

      const nextZones: Zone[] = [
        { id: "A", name: "Zone A", voltage: Number(latest.zones.A) },
        { id: "B", name: "Zone B", voltage: Number(latest.zones.B) },
        { id: "C", name: "Zone C", voltage: Number(latest.zones.C) },
      ];

      const parsedMs = Date.parse(latest.timestamp);
      const stale = Number.isFinite(parsedMs)
        ? Date.now() - parsedMs > STALE_AFTER_MS
        : false;

      setZones(nextZones);
      setDeviceId(latest.deviceId);
      setLastTimestampMs(Number.isFinite(parsedMs) ? parsedMs : null);
      setLastUpdate(
        Number.isFinite(parsedMs)
          ? new Date(parsedMs).toLocaleString()
          : latest.timestamp
      );
      setIsStale(stale);

      const activeFaults = nextZones.filter((zone) => isZoneFault(zone.voltage));

      if (activeFaults.length > 0) {
        const faultSummary = activeFaults
          .map((zone) => `${zone.name} (${zone.voltage?.toFixed(2)} V)`)
          .join(", ");
        setMessage(
          `${stale ? "STALE DATA — " : ""}Fault detected in ${faultSummary} from ${latest.deviceId}.`
        );
      } else if (stale) {
        setMessage(
          `STALE DATA — Last normal reading received from ${latest.deviceId}.`
        );
      } else {
        setMessage(
          `Latest readings received from ${latest.deviceId}. All zones normal.`
        );
      }
    } catch (error) {
      setConnected(false);
      if (error instanceof TypeError) {
        const target = API_BASE_URL || "the Vite /api proxy";
        setMessage(
          `Cannot communicate with the backend at ${target}. Check that the backend is running and CORS is enabled.`
        );
      } else if (error instanceof Error) {
        setMessage(`Cannot communicate with the backend: ${error.message}`);
      } else {
        setMessage("Cannot communicate with the backend.");
      }
      console.error(error);
    } finally {
      isFetchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    const initialTimer = window.setTimeout(() => {
      void fetchReadings();
    }, 0);

    const timer = window.setInterval(() => {
      void fetchReadings();
    }, 2000);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(timer);
    };
  }, [fetchReadings]);

  useEffect(() => {
    if (lastTimestampMs === null) {
      return;
    }
    const staleTimer = window.setInterval(() => {
      setIsStale(Date.now() - lastTimestampMs > STALE_AFTER_MS);
    }, 5000);
    return () => window.clearInterval(staleTimer);
  }, [lastTimestampMs]);

  async function sendTestReading(
    readings: { A: number; B: number; C: number }
  ) {
    try {
      preferDemoRef.current = true;
      const response = await fetch(apiUrl("/api/data"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          deviceId: "CircuitSentry-Demo",
          zones: readings,
        }),
      });

      await parseJsonResponse(response, "/api/data");
      await fetchReadings(true);
    } catch (error) {
      console.error(error);
      const detail =
        error instanceof Error ? error.message : "Unknown backend error.";
      setMessage(`Failed to send readings to the backend: ${detail}`);
    }
  }

  function simulateFault() {
    void sendTestReading({
      A: 1.65,
      B: 0.65,
      C: 1.65,
    });
  }

  function restoreNormal() {
    void sendTestReading({
      A: 1.65,
      B: 1.65,
      C: 1.65,
    });
  }

  const systemStatusText = !hasData
    ? "NO DATA RECEIVED"
    : faultCount > 0
      ? "FAULT"
      : "NORMAL";

  const systemStatusClass = !hasData
    ? "stale-text"
    : faultCount > 0
      ? "fault-text"
      : "normal-text";

  return (
    <main className="dashboard">
      <header className="header">
        <div>
          <h1>⚡ CircuitSentry</h1>
          <p>
            Intelligent PCB Fault Fingerprinting & Localization
          </p>
        </div>

        <span className="system-badge">
          {connected ? "● BACKEND ONLINE" : "● BACKEND OFFLINE"}
        </span>
      </header>

      <section className="overview">
        <div className="overview-card">
          <p>MONITORING ZONES</p>
          <h2>03</h2>
        </div>

        <div className="overview-card">
          <p>ACTIVE FAULTS</p>
          <h2 className={faultCount > 0 ? "fault-text" : ""}>
            {hasData ? faultCount : "--"}
          </h2>
        </div>

        <div className="overview-card">
          <p>SYSTEM STATUS</p>
          <h2 className={systemStatusClass}>
            {systemStatusText}
          </h2>
        </div>
      </section>

      <section className="section">
        <h2>PCB Zone Monitoring</h2>

        <p className="subtitle">
          Voltage readings received from the backend ({deviceId}
          {hasData && isStale ? " — STALE DATA" : ""})
        </p>

        <div className="zone-grid">
          {zones.map((zone) => {
            const isMissing = zone.voltage === null;
            const isFault = isZoneFault(zone.voltage);
            const badgeClass = isMissing
              ? "no-data-badge"
              : isFault
                ? "fault-badge"
                : "normal-badge";
            const badgeLabel = isMissing
              ? "NO DATA"
              : isFault
                ? "FAULT"
                : "NORMAL";
            const barWidth = isMissing
              ? 0
              : Math.max(0, Math.min(100, (zone.voltage! / 3.3) * 100));

            return (
              <article className="zone-card" key={zone.id}>
                <div className="zone-heading">
                  <h3>{zone.name}</h3>

                  <span className={badgeClass}>
                    {badgeLabel}
                  </span>
                </div>

                <p className="voltage">
                  {isMissing ? "--.--" : zone.voltage!.toFixed(2)}
                  <span> V</span>
                </p>

                <div className="voltage-track">
                  <div
                    className={`voltage-fill ${
                      isFault ? "low-fill" : ""
                    }`}
                    style={{
                      width: `${barWidth}%`,
                    }}
                  />
                </div>

                <p className="zone-description">
                  {isMissing
                    ? "NO DATA RECEIVED"
                    : isFault
                      ? "Abnormal voltage detected"
                      : "Voltage within expected range (1.35–1.95 V)"}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="alert-panel">
        <h2>Fault Detection Report</h2>

        <p>{message}</p>

        {hasData && isStale && (
          <p className="stale-text">
            STALE DATA — Latest reading is older than 60 seconds.
          </p>
        )}

        {faultZones.length > 0 && (
          <p className="fault-report">
            Suspected fault location:{" "}
            <strong>
              {faultZones
                .map((zone) => `${zone.name} (${zone.voltage?.toFixed(2)} V)`)
                .join(", ")}
            </strong>
          </p>
        )}
      </section>

      <section className="controls">
        <h2>Testing Controls</h2>

        <p className="subtitle">
          Send simulated voltage readings to the backend.
        </p>

        <div className="button-row">
          <button
            className="fault-button"
            onClick={simulateFault}
            disabled={!connected}
          >
            Simulate Fault
          </button>

          <button
            className="restore-button"
            onClick={restoreNormal}
            disabled={!connected}
          >
            Restore Normal
          </button>
        </div>
      </section>

      <footer>
        Backend: {connected ? "Connected" : "Disconnected"}
        <br />
        Device: {deviceId}
        <br />
        Last update: {lastUpdate}
        {hasData && isStale ? " (STALE DATA)" : ""}
        <br />
        CircuitSentry | ESP32-based PCB monitoring prototype
      </footer>
    </main>
  );
}

export default App;
