// Compiled only in a temporary test target, appended to the delegate source
// so no inspector, accessibility grant or test hook is needed in production.
@main
@MainActor
struct WindowDriver {
    static func main() {
        Task {
            do {
                try await Task.sleep(for: .milliseconds(100))
                guard let app = NSApp.delegate as? DockApp else { throw ClientError("MISSING_DELEGATE") }
                try await app.checkOwnWindow()
            } catch {
                FileHandle.standardError.write(Data("FAIL Window \(error)\n".utf8))
                NSApp.terminate(nil)
            }
        }
        DockApp.main()
    }
}

extension DockApp {
    private func check(_ condition: Bool, _ code: String) throws {
        guard condition else { throw ClientError(code) }
        FileHandle.standardOutput.write(Data("PASS Window \(code)\n".utf8))
    }

    private func waitFor(_ label: String, _ test: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(10)
        while !test() {
            if let message = controller?.failure ?? controller?.statusError {
                FileHandle.standardError.write(Data("Controller \(message)\n".utf8))
                throw ClientError(label)
            }
            guard Date() < deadline else { throw ClientError(label) }
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    fileprivate func checkOwnWindow() async throws {
        try await waitFor("NO_READY") { controller?.ready == true }
        guard let model = controller, let folder = ProcessInfo.processInfo.environment["WINDOW_CHECK_ROOT"],
              folder.hasPrefix("/private/tmp/skylore-window."), model.engine.fixture,
              model.engine.background else { throw ClientError("UNSAFE_TEST") }
        try check(window == nil && timer == nil && NSApp.activationPolicy() == .regular, "BACKGROUND_REGULAR")
        let handled = applicationShouldHandleReopen(NSApp, hasVisibleWindows: false)
        try await waitFor("NOT_CONNECTED") { model.connected && !model.refreshing }
        guard let main = window else { throw ClientError("MISSING_WINDOW") }
        try check(!handled && main.isVisible && main.contentView != nil, "DISPLAY")
        model.open(root: folder + "/project", name: "窗口隔离验证")
        try await waitFor("PROJECT_NOT_READY") {
            !model.working && !model.refreshing && model.project?.isReady == true
        }
        guard let project = model.project, let member = project.members?.first,
              let instance = model.status?.cursor.instanceId else { throw ClientError("NO_PROJECT") }
        try check(project.workerEpoch > 0 && model.status?.projects.count == 1, "PROJECT_WORKER")
        model.loadMember(member)
        try await waitFor("NO_SESSIONS") { !model.working && model.binding != nil }
        guard let binding = model.binding, let choice = SessionDraft(binding).choice(in: binding)
        else { throw ClientError("NO_CHOICE") }
        model.review(choice)
        try await waitFor("NO_PREVIEW") { !model.working && model.preview != nil }
        model.commit()
        try await waitFor("COMMIT_FAILED") { !model.working && model.binding != nil }
        try check(model.binding?.currentSessionId != binding.currentSessionId &&
                  model.binding?.previous == binding.currentSessionId, "SESSION_SWITCH")
        main.performClose(nil)
        try await waitFor("WINDOW_STILL_OPEN") { !main.isVisible && timer == nil }
        try await Task.sleep(for: .milliseconds(450))
        let live: Status = try await model.engine.rpc("status.read", Empty())
        try check(live.isReady && live.cursor.instanceId == instance &&
                  live.projects.first?.workerEpoch == project.workerEpoch &&
                  live.projects.first?.isReady == true, "CLOSE_PRESERVES_WORKER")
        _ = applicationShouldHandleReopen(NSApp, hasVisibleWindows: false)
        try await waitFor("NOT_REOPENED") { main.isVisible && timer != nil && !model.refreshing }
        try check(window === main && model.status?.cursor.instanceId == instance &&
                  model.project?.workerEpoch == project.workerEpoch, "REOPEN_SAME_WINDOW")
        model.loadMember(member)
        try await waitFor("MISSING_BINDING") { !model.working && model.binding != nil }
        try check(model.binding?.previous == binding.currentSessionId, "PERSISTED_SESSION")
        let status = ["instanceId": instance, "projectId": project.id]
        try JSONEncoder().encode(status).write(to: URL(fileURLWithPath: folder + "/observed.json"))
        guard let menu = NSApp.mainMenu?.item(at: 0)?.submenu,
              let index = menu.items.firstIndex(where: { $0.keyEquivalent == "q" }) else {
            throw ClientError("NO_QUIT_MENU")
        }
        try check(menu.item(at: index)?.action == #selector(NSApplication.terminate(_:)), "APPKIT_QUIT_MENU")
        menu.performActionForItem(at: index)
    }
}
