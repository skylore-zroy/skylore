import AppKit

// Exercise the real process bridge and view model, without NSApplication,
// windows, desktop automation, real credentials or access to a user project.
@main
@MainActor
struct Checks {
    static func wait(_ mode: RunLoop.Mode = .default, until: () -> Bool) {
        let limit = Date().addingTimeInterval(8)
        while !until() {
            precondition(Date() < limit, "timed out waiting in \(mode)")
            _ = RunLoop.main.run(mode: mode, before: Date().addingTimeInterval(0.025))
        }
    }

    static func main() throws {
        let args = CommandLine.arguments
        let root = args[1], node = args[2], mode = args[3]
        let home = root + "/基础 目录"
        var env = ProcessInfo.processInfo.environment
        env["MODE"] = mode
        env["EXPECTED"] = home
        let engine = try Engine(node: node, root: root, arguments: ["--background","--fixture","--home",home], environment: env)
        precondition(engine.background && engine.fixture)
        precondition((try? Engine(node: node, root: root, arguments: ["--home"], environment: env)) == nil)
        let service = Daemon(engine)
        var started = false, ended = false
        service.ready = { started = true }
        service.ended = { code in
            precondition(code == 0)
            ended = true
        }
        try service.start()
        if mode == "normal" || mode == "lost" {
            wait { started }
            if mode == "normal" { try testController(engine) }
        }
        precondition(service.requestExit())
        precondition(service.requestExit())
        wait(.modalPanel) { ended }
        precondition(!service.requestExit())
        if mode == "duplicate" {
            precondition(!started)
            precondition(!FileManager.default.fileExists(atPath: root + "/quit"))
        } else {
            let count = try String(contentsOfFile: root + "/quit", encoding: .utf8)
            let marker = try String(contentsOfFile: root + "/ended", encoding: .utf8)
            precondition(count == "1")
            precondition(marker == (mode == "lost" ? "eof" : "released"))
        }
        print("PASS Dock \(mode)")
    }

    static func testController(_ engine: Engine) throws {
        let controller = Controller(engine: engine)
        controller.ready = true
        controller.refresh()
        wait { !controller.refreshing }
        precondition(controller.connected)
        controller.open(root: "/fixture", name: "文件夹 \"A\" $(exit 1)")
        wait { !controller.working && !controller.refreshing }
        let project = controller.project!
        precondition(project.name == "示例" && project.inFlightCount == 1 && project.reconcileCount == 0)
        precondition(project.active.first?.stateTitle == "已发待确认")
        precondition(project.approvals?.first?.summary == "核对操作")
        precondition(controller.failure == nil)
        controller.loadMember(project.members!.first!)
        wait { !controller.working }
        let listing = controller.binding!
        var draft = SessionDraft(listing)
        precondition(draft.choice(in: listing)?.contextMode == .fresh)
        draft.context = .handoff
        precondition(draft.choice(in: listing) == nil)
        draft.memoryIDs.insert("id2")
        let handoff = draft.choice(in: listing)!
        precondition(handoff.references?.count == 1 && handoff.references?.first?.revision == .number(43))
        draft.context = .inherit
        precondition(draft.choice(in: listing)?.throughTurnId == "turn")
        draft.providerID = "two"
        draft.model = "M2"
        precondition(draft.choice(in: listing) == nil)
        draft.context = .fresh
        let fresh = draft.choice(in: listing)!
        precondition(fresh.model == "M2" && fresh.references == nil && fresh.sourceSessionId == nil)
        draft.target = "S3"
        precondition(draft.choice(in: listing)?.action == "switchBack")
        draft.target = "S2"
        let chosen = draft.choice(in: listing)!
        controller.review(chosen)
        wait { !controller.working }
        let preview = controller.preview!
        precondition(preview.pinnedAttempts.first?.sessionId == "S1")
        precondition((try? SessionRequest(binding: listing, choice: chosen).confirmed(preview, current: "S3")) == nil)
        controller.commit()
        controller.commit()
        wait { !controller.working && !controller.refreshing }
        precondition(controller.preview == nil && controller.binding?.currentSessionId == "S2")
        precondition(controller.notice != nil && controller.failure == nil)
        controller.loadMember(project.members!.first!)
        controller.returnToProject()
        wait { !controller.working }
        precondition(controller.member == nil && controller.binding == nil)
        print("PASS Dock status, project.open, session choice, scoped preview, one commit, old receipt isolation")
    }
}
