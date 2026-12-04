import SwiftUI

/// S25: pair this phone with the Mac. The Mac shows a single-use code (and a learnt:// link carrying the code and
/// its fingerprint) under Devices; the phone trades the code for its own revocable credential and pins the
/// Mac's fingerprint. A typed code asks the learner to compare the fingerprint before anything is saved.
struct PairView: View {
    @Environment(AppModel.self) private var model
    let message: String?

    @State private var host = "http://127.0.0.1:8765"
    @State private var code = ""
    @State private var linkFingerprint: String?
    @State private var busy = false
    @State private var error: String?
    @State private var pending: AppModel.PendingPairing?

    var body: some View {
        NavigationStack {
            Form {
                if let message {
                    Section { Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
                }
                if let pending {
                    confirmSection(pending)
                } else {
                    Section {
                        TextField("Mac address", text: $host)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("pair-host")
                        TextField("Pairing code", text: $code)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .font(.system(.title3, design: .monospaced))
                            .accessibilityIdentifier("pair-code")
                    } header: {
                        Text("Pair with your Mac")
                    } footer: {
                        Text("On the Mac, open learnt › Devices › Pair a phone. Enter the address and the code it shows. Codes work once and expire after 5 minutes.")
                    }
                    if let error {
                        Section { Text(error).foregroundStyle(.red).accessibilityIdentifier("pair-error") }
                    }
                    Section {
                        Button {
                            Task { await pair() }
                        } label: {
                            HStack {
                                Text(busy ? "Pairing…" : "Pair")
                                if busy { Spacer(); ProgressView() }
                            }
                        }
                        .disabled(busy || normalizedPairingCode(code).isEmpty || normalizedHostURL(host) == nil)
                        .accessibilityIdentifier("pair-button")
                        if model.paired != nil, model.pendingLink != nil {
                            Button("Keep the current Mac", role: .cancel) { model.pendingLink = nil }
                        }
                    }
                }
            }
            .navigationTitle("learnt")
        }
        .onAppear(perform: takeLink)
        .onChange(of: model.pendingLink) { _, _ in takeLink() }
    }

    @ViewBuilder
    private func confirmSection(_ pending: AppModel.PendingPairing) -> some View {
        Section {
            LabeledContent("Mac", value: pending.host.hostName ?? pending.host.baseURL.host() ?? "")
            LabeledContent("Fingerprint") {
                Text(pending.host.fingerprint).font(.system(.body, design: .monospaced)).accessibilityIdentifier("pair-fingerprint")
            }
        } header: {
            Text(pending.verifiedByLink ? "Fingerprint verified" : "Confirm the fingerprint")
        } footer: {
            Text(pending.verifiedByLink
                 ? "The Mac's fingerprint matches the pairing link."
                 : "Check that the Mac shows the same fingerprint under Devices. If it doesn't, cancel: another computer answered.")
        }
        Section {
            Button("It matches — finish pairing") {
                let p = pending
                self.pending = nil
                model.pendingLink = nil
                Task { await model.finishPairing(p) }
            }
            .accessibilityIdentifier("pair-confirm")
            Button("Cancel", role: .cancel) { self.pending = nil }
        }
    }

    private func takeLink() {
        guard let link = model.pendingLink else { return }
        if let h = link.host { host = h.absoluteString }
        code = link.code
        linkFingerprint = link.fingerprint
        if link.host != nil { Task { await pair() } }
    }

    private func pair() async {
        guard let url = normalizedHostURL(host), !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            let result = try await model.exchange(host: url, code: code, linkFingerprint: linkFingerprint)
            if result.verifiedByLink {
                model.pendingLink = nil
                await model.finishPairing(result)
            } else {
                pending = result
            }
        } catch let e as HostError {
            error = switch e.code {
            case "pairing_failed": "That code didn't work. It may have expired or been used already — create a new one on the Mac."
            case "pairing_rate_limited": "Too many attempts. Create a new code on the Mac."
            case "network": "Can't reach a Mac at \(url.host() ?? host). Is learnt running there, and is this phone on the same network?"
            default: e.message
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
