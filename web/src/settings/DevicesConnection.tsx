import { useEffect, useRef, useState } from "react";
import { hostDiagnosticLabels, HttpError, type ConnectionRoute, type DevicesInfo, type HostDiagnostics, type PairedDevice, type PairingOffer, type RouteCheck } from "@learnt/protocol";
import { api, relativeTime } from "../api.ts";
import { PairingDialog } from "../components/Devices.tsx";
import { Card } from "./fields.tsx";

export function DevicesConnection({ locked }: { locked: boolean }) {
  const [info, setInfo] = useState<DevicesInfo | null>(null);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [revoke, setRevoke] = useState<PairedDevice | null>(null);
  const [checks, setChecks] = useState<Partial<Record<ConnectionRoute, RouteCheck>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  const [diagnostics, setDiagnostics] = useState<HostDiagnostics>();
  const [diagnosticsMessage, setDiagnosticsMessage] = useState("");
  const [diagnosticsRetry, setDiagnosticsRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setDiagnostics(undefined);
    setDiagnosticsMessage("");
    void api.diagnostics().then((result) => {
      if (active) setDiagnostics(result);
    }, (failure: unknown) => {
      if (!active) return;
      setDiagnosticsMessage(failure instanceof HttpError && failure.status === 404
        ? "This host does not provide diagnostics." : "Host readiness is unavailable.");
    });
    return () => { active = false; };
  }, [diagnosticsRetry, locked]);
  const readiness = diagnostics && hostDiagnosticLabels(diagnostics);

  useEffect(() => {
    if (locked) return;
    let active = true;
    const refresh = async () => {
      if (pending.current) return;
      try {
        const next = await api.devices();
        if (!active || pending.current) return;
        setInfo(next);
        setOffer((previous) => previous && (
          next.pairing ?? (Date.parse(previous.expiresAt) <= Date.now() ? previous : null)
        ));
      } catch (failure) {
        if (active && !pending.current) setError((failure as Error).message);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => { active = false; window.clearInterval(timer); };
  }, [locked]);

  const run = async (action: () => Promise<void>) => {
    if (locked || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const pair = () => run(async () => setOffer(await api.createPairing()));

  return <>
    <Card title="Host readiness" actions={<button className="btn btn--secondary btn--small" type="button"
      onClick={() => setDiagnosticsRetry((value) => value + 1)}>Refresh readiness</button>}>
      <div className="settings-detail" role="status">
        {readiness ? <>
          <span>Host · {readiness.host}</span>
          <span>Library database · {readiness.database}</span>
          <span>Tutor provider · {readiness.provider}</span>
        </> : <span>{diagnosticsMessage || "Checking host readiness…"}</span>}
      </div>
    </Card>
    {error && <p className="setting-error" role="alert">{error}</p>}
    {!info ? <p className="settings-empty">{locked ? "Connect to the Mac to manage paired devices." : "Loading devices…"}</p> : <>
      <div className="settings-connection-identity">
        <Card title="Host Mac">
          <div className="settings-detail"><strong>{info.hostName ?? "Mac host"}</strong><code>{info.fingerprint}</code></div>
        </Card>
        <Card title="learnt account">
          <div className="settings-detail">
            <span>{info.routes?.some((route) => route.kind === "Relay" && route.configured) ? "This Mac is registered for relay." : "This Mac has no relay registration."}</span>
            {info.relayAccountUrl && <a href={info.relayAccountUrl} target="_blank" rel="noreferrer">Open relay account</a>}
          </div>
        </Card>
      </div>
      <Card title="Paired devices" actions={<button type="button" className="btn btn--primary btn--small" onClick={() => void pair()} disabled={locked || busy}>Pair a device</button>}>
        {!info.devices.length ? <p className="settings-detail">No paired devices.</p> :
          <div className="settings-table-scroll"><table className="settings-data-table">
            <thead><tr><th>Device</th><th>Current route</th><th>Latency</th><th>Last seen</th><th>Access</th></tr></thead>
            <tbody>{info.devices.map((device) => <tr key={device.id}>
              <th scope="row">{device.name}</th>
              <td>{device.route ?? "Disconnected"}</td>
              <td>{device.latencyMs === undefined ? "—" : `${device.latencyMs} ms`}</td>
              <td>{device.lastSeenAt ? relativeTime(device.lastSeenAt) : "—"}</td>
              <td><button type="button" className="btn btn--secondary btn--small" disabled={locked || busy} aria-label={`Revoke ${device.name}`}
                onClick={() => setRevoke(device)}>Revoke</button></td>
            </tr>)}</tbody>
          </table></div>}
        {revoke && <div className="settings-detail" role="group" aria-label="Confirm device revocation">
          <p>The session on <strong>{revoke.name}</strong> will close immediately. The device will need to pair again.</p>
          <div className="setting-control">
            <button className="btn btn--secondary btn--small" type="button" disabled={busy} onClick={() => setRevoke(null)}>Cancel</button>
            <button className="btn btn--primary btn--small" type="button" disabled={locked || busy}
              onClick={() => void run(async () => {
                await api.revokeDevice(revoke.id);
                setRevoke(null);
                setInfo(await api.devices());
              })}>Confirm revoke</button>
          </div>
        </div>}
      </Card>
      <Card title="Connection routes">
        {info.routes?.map((route) => {
          const check = checks[route.kind];
          return <div className="setting-row" key={route.kind}>
            <div className="setting-info"><strong>{route.kind}</strong>
              <p className="setting-description">{route.detail}{route.latencyMs !== undefined && ` · ${route.latencyMs} ms`}</p>
              {route.addresses.map((address) => <code className="devices__url" key={address}>{address}</code>)}
              {check && <p role="status" className="setting-description">{check.detail}{check.latencyMs !== undefined && ` · ${check.latencyMs} ms`}</p>}
            </div>
            <div className="setting-control">
              <label className="settings-route-toggle"><input type="checkbox" role="switch" aria-label={`Enable ${route.kind} route`}
                checked={route.configured && route.enabled} disabled={locked || busy || !route.configured}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void run(async () => {
                    const { routes } = await api.setConnectionRoute(route.kind, enabled);
                    setInfo((current) => current && { ...current, routes });
                    setChecks((current) => ({ ...current, [route.kind]: undefined }));
                  });
                }} /> Enabled</label>
              <button type="button" className="btn btn--secondary btn--small" disabled={locked || busy} aria-label={`Test ${route.kind} connection`}
                onClick={() => void run(async () => {
                  const result = await api.checkConnectionRoute(route.kind);
                  setChecks((current) => ({ ...current, [route.kind]: result }));
                })}>Test connection</button>
            </div>
          </div>;
        })}
      </Card>
    </>}
    {!locked && offer && <PairingDialog offer={offer} busy={busy} error={error} onRenew={() => void pair()} onClose={() => void run(async () => {
      await api.cancelPairing();
      setOffer(null);
    })} />}
  </>;
}
