import BackgroundTasks
import ExpoModulesCore

/// The time iOS gives the app while the phone charges and is not being used. Everything here runs on the main queue.
final class ChargeTime {
  static let shared = ChargeTime()
  /// Also in app.json, under BGTaskSchedulerPermittedIdentifiers.
  static let name = "ai.limitful.charging"

  private(set) var task: BGTask?
  var changed: ((Bool) -> Void)?

  func begin(_ task: BGTask) {
    self.task = task
    task.expirationHandler = { [weak self] in
      DispatchQueue.main.async { self?.end(done: false) }
    }
    schedule()
    changed?(true)
  }

  func end(done: Bool) {
    guard let task else { return }
    self.task = nil
    changed?(false)
    task.setTaskCompleted(success: done)
  }

  /// Ask for the next time. Asking again replaces the last request.
  func schedule() {
    let request = BGProcessingTaskRequest(identifier: ChargeTime.name)
    // Without this iOS stops an app that keeps the processor busy.
    request.requiresExternalPower = true
    // The simulator, and a phone with background refresh turned off, refuse.
    try? BGTaskScheduler.shared.submit(request)
  }
}

public class ChargingDelegate: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // iOS accepts this only before the app has finished launching.
    BGTaskScheduler.shared.register(forTaskWithIdentifier: ChargeTime.name, using: .main) { task in
      ChargeTime.shared.begin(task)
    }
    return true
  }
}

public class ChargingModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Charging")

    Events("change")

    OnCreate {
      DispatchQueue.main.async { [weak self] in
        ChargeTime.shared.changed = { on in self?.sendEvent("change", ["on": on]) }
      }
    }

    OnDestroy {
      DispatchQueue.main.async { ChargeTime.shared.changed = nil }
    }

    AsyncFunction("schedule") { ChargeTime.shared.schedule() }.runOnQueue(.main)

    AsyncFunction("cancel") {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: ChargeTime.name)
    }.runOnQueue(.main)

    AsyncFunction("running") { () -> Bool in ChargeTime.shared.task != nil }.runOnQueue(.main)

    AsyncFunction("finished") { ChargeTime.shared.end(done: true) }.runOnQueue(.main)
  }
}
