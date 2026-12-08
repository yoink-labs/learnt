import SwiftUI

/// Tracks attached roots without extending the lifetime of their views or windows.
final class LessonWindowRoots<Root: AnyObject, Window: AnyObject> {
  private let roots = NSMapTable<Root, NSString>.weakToStrongObjects()
  private let window: (Root) -> Window?

  init(window: @escaping (Root) -> Window?) {
    self.window = window
  }

  func register(_ root: Root, id: String) {
    roots.setObject(id as NSString, forKey: root)
  }

  func id(for target: Window?) -> String? {
    guard let target else { return nil }
    return roots.keyEnumerator().allObjects.compactMap { $0 as? Root }
      .first(where: { window($0) === target })
      .flatMap { roots.object(forKey: $0) as String? }
  }

  func isOpen(_ id: String) -> Bool {
    roots.keyEnumerator().allObjects.compactMap { $0 as? Root }
      .contains { roots.object(forKey: $0) as String? == id && window($0) != nil }
  }

  func close(_ target: Window?) -> String? {
    guard let target else { return nil }
    var id: String?
    for case let root as Root in roots.keyEnumerator().allObjects where window(root) === target {
      id = roots.object(forKey: root) as String?
      roots.removeObject(forKey: root)
    }
    return id
  }
}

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
