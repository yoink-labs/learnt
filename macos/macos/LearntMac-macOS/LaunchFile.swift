import Foundation

/// Reads and deletes a launch file written by the launcher (host/src/launchFile.ts).
enum LaunchFile {
  struct Contents: Decodable {
    let hostUrl: String
    let token: String
    let lessonId: String?
  }

  struct Refused: Error {
    let message: String
  }

  /// The real home folder (NSHomeDirectory() is the sandbox container).
  static var launchDir: String {
    let home = getpwuid(getuid()).flatMap { String(validatingCString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
    return home + "/Library/Application Support/learnt/launch"
  }

  static func take(path: String, directoryPath dir: String = launchDir) -> Result<Contents, Refused> {
    let refuse = { (why: String) in Result<Contents, Refused>.failure(Refused(message: "Refused the launch file: \(why). Open learnt from its launcher again.")) }
    let url = URL(fileURLWithPath: path)
    guard url.deletingLastPathComponent().path == dir, url.lastPathComponent.hasPrefix("native-") else {
      return refuse("it is not in \(dir)")
    }
    let directory = open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
    guard directory >= 0 else { return refuse("its folder cannot be opened safely") }
    defer { close(directory) }
    var dirInfo = stat()
    guard fstat(directory, &dirInfo) == 0, (dirInfo.st_mode & S_IFMT) == S_IFDIR, dirInfo.st_uid == getuid(),
      (dirInfo.st_mode & 0o777) == 0o700
    else { return refuse("its folder is not private to you") }
    // O_NOFOLLOW: never read through a symlink planted at that name.
    let fd = openat(directory, url.lastPathComponent, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
    guard fd >= 0 else { return refuse("it can't be opened (already used or expired?)") }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid(),
      (info.st_mode & 0o777) == 0o600, info.st_nlink == 1, info.st_size > 0, info.st_size < 4096
    else {
      return refuse("it is not a private file of yours")
    }
    guard unlinkat(directory, url.lastPathComponent, 0) == 0,
      fstat(fd, &info) == 0, info.st_nlink == 0
    else { return refuse("it could not be claimed for single use") }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    guard let data = try? handle.read(upToCount: 4096), data.count < 4096 else { return refuse("it cannot be read") }
    guard let contents = try? JSONDecoder().decode(Contents.self, from: data) else { return refuse("it is malformed") }
    return .success(contents)
  }
}
