import SwiftUI

/// Fill the scene's own storage before creating either classroom surface.
func initializeWindowID(_ stored: Binding<String>) {
  if stored.wrappedValue.isEmpty {
    stored.wrappedValue = UUID().uuidString
  }
}

struct LessonWindow<Content: View>: View {
  @SceneStorage("learnt.windowId") private var windowId = ""
  @ViewBuilder let content: (String) -> Content

  var body: some View {
    Group {
      if windowId.isEmpty {
        ProgressView("Opening your library…")
      } else {
        content(windowId)
      }
    }
    .onAppear { initializeWindowID($windowId) }
  }
}
