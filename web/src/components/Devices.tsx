import { useEffect, useRef, useState } from "react";
import { pairingTime, type PairingOffer } from "@learnt/protocol";

export function PairingDialog({ offer, busy, error, onClose, onRenew }: {
  offer: PairingOffer; busy: boolean; error?: string; onClose: () => void; onRenew: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(Date.now);
  const expired = Date.parse(offer.expiresAt) <= now;

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => { window.clearInterval(timer); modal.close(); };
  }, []);

  return <dialog ref={dialog} className="equation-dialog devices-dialog" aria-labelledby="pairing-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <div className="equation-dialog__header"><h2 id="pairing-title">Pair a new device</h2></div>
    <div className="devices pairing-dialog__body">
      <p>Scan the QR code to open learnt on your phone, or enter the code in <strong>Pair with a Mac</strong>.</p>
      <div className="pairing-dialog__details">
        {!expired && offer.qr && <PairingQr matrix={offer.qr} />}
        <div>
          {!expired && <div className="devices__code" aria-label={`Pairing code ${offer.code.split("").join(" ")}`}>{offer.code}</div>}
          <p className="meta" role="timer" aria-live="off">
            {expired ? "This code has expired. Create a new one." : `Single use · expires in ${pairingTime(offer.expiresAt, now)}`}
          </p>
          <dl className="devices__facts">
            <dt>Mac</dt><dd>{offer.hostName}</dd>
            <dt>Fingerprint</dt><dd><code>{offer.fingerprint}</code></dd>
            <dt>Addresses</dt><dd>{offer.urls.map((url) => <code className="devices__url" key={url}>{url}</code>)}</dd>
          </dl>
        </div>
      </div>
      {error && <p className="setting-error" role="alert">{error}</p>}
      <p>Confirm that the phone shows the same fingerprint before you continue.</p>
      <div className="devices__actions">
        <button className="btn btn--secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button>
        {expired && <button className="btn btn--primary" type="button" onClick={onRenew} disabled={busy}>New code</button>}
      </div>
    </div>
  </dialog>;
}

export function PairingQr({ matrix }: { matrix: string[] }) {
  const size = matrix.length + 8;
  const path = matrix.flatMap((row, y) => [...row].map((pixel, x) => pixel === "1" ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("");
  return <svg className="pairing-dialog__qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pairing QR code" shapeRendering="crispEdges">
    <rect width={size} height={size} fill="white" />
    <path d={path} fill="black" />
  </svg>;
}
