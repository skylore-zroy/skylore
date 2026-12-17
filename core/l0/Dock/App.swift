import AppKit
import SwiftUI

@main
@MainActor
final class DockApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var daemon: Daemon?
    private var controller: Controller?
    private var window: NSWindow?
    private var timer: Timer?
    private var awaitingExit = false

    static func main() {
        let app = NSApplication.shared
        let delegate = DockApp()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenus()
        do {
            let info = Bundle.main.infoDictionary
            let engine = try Engine(node: info?["NODE"] as? String ?? "",
                                    root: info?["ENGINE_ROOT"] as? String ?? "",
                                    arguments: Array(CommandLine.arguments.dropFirst()),
                                    environment: ProcessInfo.processInfo.environment)
            let model = Controller(engine: engine)
            controller = model
            let service = Daemon(engine)
            daemon = service
            service.ready = {
                model.ready = true
                if model.window?.isVisible == true { model.refresh() }
            }
            service.ended = { [weak self] code in
                model.ready = false
                if code != 0 { Self.log("DAEMON_EXIT_\(code)") }
                if self?.awaitingExit == true { NSApp.reply(toApplicationShouldTerminate: true) }
                else { NSApp.terminate(nil) }
            }
            try service.start()
            if !engine.background { showWindow() }
        } catch {
            Self.log((error as? ClientError)?.code ?? "ENGINE_START_FAILED")
            if !CommandLine.arguments.contains("--background") {
                let alert = NSAlert()
                alert.messageText = "无法启动 Skylore 开发版"
                alert.informativeText = "请检查 Node 和工程路径，重新运行 build-dock.sh。"
                alert.runModal()
            }
            NSApp.terminate(nil)
        }
    }

    private static func log(_ code: String) {
        FileHandle.standardError.write(Data("Skylore L2 \(code)\n".utf8))
    }

    @objc private func showWindow() {
        guard let controller else { return }
        if window == nil {
            let main = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 990, height: 685),
                                styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                backing: .buffered, defer: false)
            main.title = controller.engine.fixture ? "Skylore L2 · 隔离测试" : "Skylore L2 · 开发版"
            main.isReleasedWhenClosed = false
            main.isRestorable = false
            main.delegate = self
            main.contentView = NSHostingView(rootView: Dashboard(controller: controller))
            main.contentMinSize = NSSize(width: 820, height: 540)
            main.center()
            window = main
            controller.window = main
        }
        guard let window else { return }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        controller.refresh()
        if timer == nil {
            timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.controller?.refresh() }
            }
        }
    }

    func windowWillClose(_ notification: Notification) {
        timer?.invalidate()
        timer = nil
        controller?.returnToProject()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if awaitingExit { return .terminateLater }
        guard daemon?.requestExit() == true else { return .terminateNow }
        awaitingExit = true
        controller?.stopping = true
        timer?.invalidate()
        if let sheet = window?.attachedSheet { window?.endSheet(sheet, returnCode: .cancel) }
        return .terminateLater
    }

    @objc private func chooseFolder() { showWindow(); controller?.chooseProject() }
    @objc private func refresh() { controller?.refresh() }

    private func menuItem(_ title: String, _ action: Selector, _ key: String = "",
                          target: AnyObject? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target
        return item
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let submenu = NSMenu(title: title)
            for item in items { submenu.addItem(item) }
            let parent = NSMenuItem()
            parent.submenu = submenu
            bar.addItem(parent)
            return submenu
        }
        _ = menu("Skylore L2", [
            menuItem("显示管理窗口", #selector(showWindow), "1", target: self),
            menuItem("隐藏 Skylore L2", #selector(NSApplication.hide(_:)), "h"),
            .separator(), menuItem("退出 Skylore L2", #selector(NSApplication.terminate(_:)), "q")
        ])
        _ = menu("文件", [
            menuItem("新建或打开项目…", #selector(chooseFolder), "o", target: self),
            menuItem("刷新状态", #selector(refresh), "r", target: self),
            .separator(), menuItem("关闭窗口", #selector(NSWindow.performClose(_:)), "w")
        ])
        _ = menu("编辑", [
            menuItem("剪切", #selector(NSText.cut(_:)), "x"),
            menuItem("复制", #selector(NSText.copy(_:)), "c"),
            menuItem("粘贴", #selector(NSText.paste(_:)), "v"),
            menuItem("全选", #selector(NSText.selectAll(_:)), "a")
        ])
        NSApp.windowsMenu = menu("窗口", [menuItem("最小化", #selector(NSWindow.performMiniaturize(_:)), "m")])
        NSApp.mainMenu = bar
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(menuItem("显示管理窗口", #selector(showWindow), target: self))
        if let model = controller {
            menu.addItem(.separator())
            menu.addItem(withTitle: model.stateLabel, action: nil, keyEquivalent: "")
            for project in model.status?.projects.prefix(8) ?? [] {
                let count = project.stale ? "" : " · 在途 \(project.inFlightCount)"
                let label = "\(project.name) · \(project.stateTitle)" + count
                menu.addItem(withTitle: label, action: nil, keyEquivalent: "")
            }
            model.refresh()
        }
        return menu
    }
}
