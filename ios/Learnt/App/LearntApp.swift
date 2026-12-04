import SwiftUI

@main
struct LearntApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .task { await model.start() }
                .onOpenURL { url in
                    if let link = PairingLink(url: url) { model.pendingLink = link }
                }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            switch model.phase {
            case .starting:
                ProgressView("Connecting to learnt…")
            case .unpaired(let message):
                PairView(message: message)
            case .unreachable(let message):
                UnreachableView(message: message)
            case .connected:
                if model.pendingLink != nil {
                    // A new pairing link while paired: offer to switch Macs.
                    PairView(message: nil)
                } else {
                    HomeView()
                }
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, case .unreachable = model.phase { Task { await model.connect() } }
        }
    }
}

struct UnreachableView: View {
    @Environment(AppModel.self) private var model
    let message: String
    @State private var retrying = false

    var body: some View {
        ContentUnavailableView {
            Label("Mac unreachable", systemImage: "wifi.exclamationmark")
        } description: {
            Text(message)
        } actions: {
            Button(retrying ? "Retrying…" : "Retry connection") {
                retrying = true
                Task {
                    await model.connect()
                    retrying = false
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(retrying)
            Button("Pair with another Mac", role: .destructive) { model.unpair() }
        }
    }
}
