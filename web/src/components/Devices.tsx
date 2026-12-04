/** Devices: paired phones, "Pair a phone" with a single-use code, and revocation (S25-lite). */
import { useEffect, useRef, useState } from "react";
import type { DevicesInfo, PairedDevice, PairingOffer } from "@learnt/protocol";
import { relativeTime } from "../api.ts";
import { countdown, devicesApi, pairedDate } from "../devices.ts";

export interface DevicesPanelProps {
  info: DevicesInfo | null;
  offer: PairingOffer | null;
  now: number;
  busy: boolean;
  error: string | null;
  onPair: () => void;
  onCancelPairing: () => void;
  onRevoke: (device: PairedDevice) => void;
}

/** The dialog's content, without effects (rendered statically in tests). */
export function DevicesPanel({ info, offer, now, busy, error, onPair, onCancelPairing, onRevoke }: DevicesPanelProps) {
  const expired = offer !== null && Date.parse(offer.expiresAt) <= now;
  return (
    <div className="devices">
      {error && <div className="form-error" role="alert">{error}</div>}
      {offer ? (
        <section className="devices__pairing" aria-labelledby="pairing-title">
          <h3 id="pairing-title" className="devices__heading">Pair a phone</h3>
          <p className="meta">Open learnt on the phone, choose Pair with a Mac and enter this code.</p>
          <div className="devices__code" data-testid="pairing-code" aria-label={`Pairing code ${offer.code.split("").join(" ")}`}>
            {offer.code}
          </div>
          <p className="meta" role="timer" aria-live="off">
            {expired ? "This code has expired. Create a new one." : `Single use · expires in ${countdown(offer.expiresAt, now)}`}
          </p>
          <dl className="devices__facts">
            <dt>Mac fingerprint</dt>
            <dd><code data-testid="pairing-fingerprint">{offer.fingerprint}</code></dd>
            <dt>Mac</dt>
            <dd>{offer.hostName}</dd>
            <dt>Addresses</dt>
            <dd>
              {offer.urls.map((url) => (
                <code key={url} className="devices__url">{url}</code>
              ))}
            </dd>
            <dt>Pairing link</dt>
            <dd><code className="devices__url">{offer.link}</code></dd>
          </dl>
          <p className="meta">Check that the phone shows the same fingerprint before you continue.</p>
          <div className="devices__actions">
            <button className="btn btn--secondary btn--small" type="button" onClick={onCancelPairing} disabled={busy}>
              Cancel
            </button>
            {expired && (
              <button className="btn btn--primary btn--small" type="button" onClick={onPair} disabled={busy}>
                New code
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="devices__actions">
          <span className="meta">
            {info?.lan.enabled ? "Phones on this network can reach this Mac." : "Phones can reach this Mac only when learnt runs with --lan (or from the simulator)."}
          </span>
          <button className="btn btn--primary btn--small" type="button" onClick={onPair} disabled={busy || !info}>
            Pair a phone
          </button>
        </div>
      )}

      <section aria-labelledby="paired-title">
        <h3 id="paired-title" className="devices__heading">Paired devices</h3>
        {!info ? (
          <p className="meta">Loading…</p>
        ) : info.devices.length === 0 ? (
          <p className="meta">No paired devices.</p>
        ) : (
          <ul className="devices__list">
            {info.devices.map((d) => (
              <li key={d.id} className="devices__row">
                <div>
                  <div className="devices__name">{d.name}</div>
                  <div className="meta">
                    Paired {pairedDate(d.createdAt)}
                    {d.lastSeenAt && <> · Last seen {relativeTime(d.lastSeenAt, now)}</>}
                  </div>
                </div>
                <button className="btn btn--secondary btn--small" type="button" onClick={() => onRevoke(d)} disabled={busy}
                  aria-label={`Revoke ${d.name}`}>
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
        {info && <p className="meta">This Mac’s fingerprint: <code>{info.fingerprint}</code></p>}
      </section>
    </div>
  );
}

export function DevicesDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<DevicesInfo | null>(null);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const refresh = () => devicesApi.list().then((next) => {
    setInfo(next);
    setOffer(next.pairing);
  }, (e: Error) => setError(e.message));
  useEffect(() => {
    void refresh();
  }, []);

  // Tick the countdown and pick up a phone that paired (the code is gone and a device appeared).
  useEffect(() => {
    if (!offer) return;
    let cancelled = false;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      devicesApi.list().then((next) => {
        if (cancelled) return;
        setInfo(next);
        // Gone before it expired: a phone used it (or it was cancelled elsewhere). Expired codes stay shown as expired.
        if (next.pairing && next.pairing.code !== offer.code) setOffer(next.pairing);
        else if (!next.pairing && Date.parse(offer.expiresAt) > Date.now()) setOffer(null);
      }, () => {});
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearInterval(poll);
    };
  }, [offer]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="equation-dialog devices-dialog" aria-labelledby="devices-title" onCancel={onClose}>
      <div className="equation-dialog__header">
        <h2 id="devices-title">Devices</h2>
        <button className="btn btn--secondary btn--small" type="button" onClick={onClose}>Close</button>
      </div>
      <DevicesPanel
        info={info}
        offer={offer}
        now={now}
        busy={busy}
        error={error}
        onPair={() => run(async () => {
          setOffer(await devicesApi.createPairing());
          setNow(Date.now());
        })}
        onCancelPairing={() => run(async () => {
          await devicesApi.cancelPairing();
          setOffer(null);
          await refresh();
        })}
        onRevoke={(d) => {
          if (!window.confirm(`Revoke ${d.name}? It will be signed out at once and must be paired again.`)) return;
          void run(async () => {
            await devicesApi.revoke(d.id);
            await refresh();
          });
        }}
      />
    </dialog>
  );
}
