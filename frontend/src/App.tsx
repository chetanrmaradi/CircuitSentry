
import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE_URL, apiUrl, parseJsonResponse } from "./api";
import "./App.css";

type Zone = {
  id: string;
  name: string;
  voltage: number;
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

const initialZones: Zone[] = [
  { id: "A", name: "Zone A", voltage: 1.65 },
  { id: "B", name: "Zone B", voltage: 1.65 },
  { id: "C", name: "Zone C", voltage: 1.65 },
];

function App() {
  const [zones, setZones] = useState<Zone[]>(initialZones);
  const [connected, setConnected] = useState(false);
  const [lastUpdate, setLastUpdate] = useState("Waiting for data...");
  const [message, setMessage] = useState(
    "Waiting for backend readings."
  );
  const isFetchingRef = useRef(false);

  const faultCount = zones.filter(
    (zone) => Math.abs(zone.voltage - 1.65) > 0.30
  ).length;

  const faultZone = zones.find(
    (zone) => Math.abs(zone.voltage - 1.65) > 0.30
  );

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

      if (events.length > 0) {
        const latest = events[events.length - 1];

        setZones([
          { id: "A", name: "Zone A", voltage: Number(latest.zones.A) },
          { id: "B", name: "Zone B", voltage: Number(latest.zones.B) },
          { id: "C", name: "Zone C", voltage: Number(latest.zones.C) },
        ]);

        setLastUpdate(
          new Date(latest.timestamp).toLocaleTimeString()
        );

        setMessage(
          `Latest readings received from ${latest.deviceId}.`
        );
      } else {
        setMessage("Backend connected. Waiting for sensor readings.");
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

  async function sendTestReading(
    readings: { A: number; B: number; C: number }
  ) {
    try {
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
    sendTestReading({
      A: 1.65,
      B: 0.65,
      C: 1.65,
    });
  }

  function restoreNormal() {
    sendTestReading({
      A: 1.65,
      B: 1.65,
      C: 1.65,
    });
  }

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
            {faultCount}
          </h2>
        </div>

        <div className="overview-card">
          <p>SYSTEM STATUS</p>
          <h2 className={faultCount > 0 ? "fault-text" : "normal-text"}>
            {faultCount > 0 ? "WARNING" : "NORMAL"}
          </h2>
        </div>
      </section>

      <section className="section">
        <h2>PCB Zone Monitoring</h2>

        <p className="subtitle">
          Voltage readings received from the backend
        </p>

        <div className="zone-grid">
          {zones.map((zone) => {
            const isFault = Math.abs(zone.voltage - 1.65) > 0.30;

            return (
              <article className="zone-card" key={zone.id}>
                <div className="zone-heading">
                  <h3>{zone.name}</h3>

                  <span
                    className={
                      isFault ? "fault-badge" : "normal-badge"
                    }
                  >
                    {isFault ? "FAULT" : "NORMAL"}
                  </span>
                </div>

                <p className="voltage">
                  {zone.voltage.toFixed(2)}
                  <span> V</span>
                </p>

                <div className="voltage-track">
                  <div
                    className={`voltage-fill ${
                      isFault ? "low-fill" : ""
                    }`}
                    style={{
                      width: `${Math.max(
                        0,
                        Math.min(100, (zone.voltage / 3.3) * 100)
                      )}%`,
                    }}
                  />
                </div>

                <p className="zone-description">
                  {isFault
                    ? "Abnormal voltage detected"
                    : "Voltage within expected range"}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      <section className="alert-panel">
        <h2>Fault Detection Report</h2>

        <p>{message}</p>

        {faultZone && (
          <p className="fault-report">
            Suspected fault location: <strong>{faultZone.name}</strong>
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
        Last update: {lastUpdate}
        <br />
        CircuitSentry | ESP32-based PCB monitoring prototype
        <br />
        Demo mode — test readings are simulated, not live hardware data.
      </footer>
    </main>
  );
}

export default App;
