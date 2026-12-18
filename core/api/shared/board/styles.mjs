// API-03 visual tokens and layout, scoped to the embedding element.
export const styles = String.raw`:host {display:block;min-width:0;container-type:inline-size;
  color-scheme:light;
  --ink:#172535; --sub:#526478; --muted:#5f6f82;
  --border:#dce3eb; --rule:#e8edf3; --ground:#f5f7fa; --paper:#fff;
  --brand:#225bce; --wash:#eaf1ff; --focus:#1459d5;
  --ok:#08734e; --danger:#ae3b25; --pause:#8b560c;
  --shadow:0 2px 5px #1b355205,0 10px 26px #1b355204;
  font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  color:var(--ink); background:var(--ground);text-align:left;overflow-wrap:anywhere;
}
* {box-sizing:border-box}
h1,h2,h3,p,ol,dl,dd {margin:0}
button,input,select {color:inherit;font:inherit}
button,select {cursor:pointer}
button {display:inline-flex;align-items:center;justify-content:center;gap:7px;background:none;border:0;border-radius:7px;padding:6px 10px;min-height:34px;font-weight:500}
button:hover:not(:disabled),.choice:hover {background:#edf2f8}
button:disabled {color:#66768a;cursor:default;background:#eff2f6}
input,select {min-width:0}
:focus-visible,.search:focus-within {outline:3px solid var(--focus);outline-offset:3px}
h1:focus,main:focus,.search input:focus {outline:none}
svg.ic {flex:none;vertical-align:middle}
time,.identity,.filters span {font-variant-numeric:tabular-nums}
small,.muted,time,.note {color:var(--muted)}
small {font-size:12px}
time {font-size:13px}
.sr-only,.skip:not(:focus) {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.skip:focus {position:fixed;z-index:20;background:white;top:8px;left:8px;padding:8px 12px}
.frame {width:min(1380px,94%);margin-inline:auto}
header {background:var(--paper);border-bottom:1px solid var(--border)}
.mast,.brand,.project,nav,.sync,.tools,.sample,.motion,.heading,.pinset,.toolbar,.filters,.queries,.search,.flag,.task-link,.identity,.note,.flow-tools,.rail,.track-title,.summary,.quick,.node-meta,.detail-head,.detail-foot,.related,.notice {display:flex;align-items:center}
.mast {min-height:68px;gap:22px}
.brand {font-size:20px;font-weight:720;gap:9px;letter-spacing:-.65px}
.project {gap:5px;color:var(--sub);border-left:1px solid var(--border);padding-left:20px}
.project select {font-size:14px;color:var(--ink);font-weight:550}
nav {gap:12px;margin-inline:auto;height:68px}
nav button {height:100%;border-radius:0;color:var(--sub);position:relative;padding-inline:14px}
nav button[aria-current],nav button:hover:not(:disabled) {color:var(--brand);background:transparent}
nav button[aria-current] {font-weight:650}
nav button[aria-current]::after {content:"";height:3px;border-radius:3px 3px 0 0;position:absolute;inset:auto 8px 0;background:var(--brand)}
.sync {font-size:13px;color:var(--sub);gap:7px;white-space:nowrap}
.sync i {width:7px;height:7px;background:#169668;border-radius:50%;box-shadow:0 0 0 3px #e7f7ef}
.sync.warn i {background:#b85617;box-shadow:0 0 0 3px #ffeddb}
.tools {gap:8px;padding-block:15px;font-size:13px;color:var(--muted)}
.sample {gap:5px}
.sample span {white-space:pre}
.choice {position:relative;border-radius:6px;display:inline-flex;align-items:center;max-width:100%}
.choice select {appearance:none;background:transparent;padding:5px 24px 5px 7px;border:0;border-radius:6px;position:relative;z-index:1;min-height:32px;white-space:nowrap}
.choice .ic {position:absolute;right:5px;pointer-events:none}
.tools .choice {margin-left:5px;color:var(--sub);background:#e9eef4}
.motion {margin-left:auto;cursor:pointer;gap:8px;position:relative}
.motion input {position:absolute;width:1px;height:1px;opacity:0}
.motion span {display:flex;align-items:center;width:27px;height:16px;border-radius:10px;background:#788799;padding:2px}
.motion span::after {content:"";width:12px;height:12px;border-radius:50%;background:white}
.motion input:checked+span {background:var(--brand);justify-content:flex-end}
.motion input:focus-visible+span {outline:3px solid var(--focus);outline-offset:3px}
.notice {border-radius:9px;gap:10px;padding:12px 16px;background:#fff5e4;color:#844b09;border:1px solid #efd5a9;font-size:13px}
main {padding-block:14px 40px}
.heading {justify-content:space-between;gap:14px;margin-bottom:22px;flex-wrap:wrap}
h1 {display:flex;align-items:baseline;gap:14px;letter-spacing:-.6px;font-size:26px;font-weight:680}
h1 small {font-size:14px;font-weight:400;letter-spacing:0}
h2 {font-size:18px;line-height:1.4}
h3 {font-size:14px;margin-block:18px 7px}
.heading p {font-size:13px;margin-top:5px;color:var(--muted)}
.primary {background:#1e3655;color:white;padding:9px 15px;min-height:38px;white-space:nowrap}
.primary:hover:not(:disabled) {background:#264d7a}
.secondary,.member,.queries .choice {background:white;border:1px solid var(--border);font-size:13px;padding:0 10px;color:var(--sub)}
.secondary {min-height:36px}
.pinset {gap:6px}
.pinset .primary {margin-left:5px}
.pin-tag {border:1px solid var(--border);min-height:36px;background:white;padding:4px 8px;gap:4px;color:var(--muted)}
.pin-tag .identity,.rail .identity {background:transparent;padding:0 2px}
.panel {border:1px solid var(--border);background:var(--paper);border-radius:14px;box-shadow:var(--shadow)}
.toolbar {justify-content:space-between;gap:12px;flex-wrap:wrap;padding:16px 18px}
.filters {gap:3px;flex-wrap:wrap}
.filters button {color:var(--sub);font-size:13px;padding-inline:12px}
.filters button[aria-pressed=true] {background:var(--wash);color:#194faf;font-weight:650}
.filters span {font-size:12px}
.queries {gap:10px}
.queries .choice {padding-inline:4px}
.search {gap:7px;border:1px solid var(--border);border-radius:7px;height:34px;color:var(--muted);padding:0 9px}
.search input {width:160px;background:none;border:0;font-size:13px;color:var(--ink)}
.search input::placeholder {color:#65768a}
table {width:100%;border-collapse:collapse;table-layout:fixed;text-align:left}
thead {background:#f7f9fb;color:var(--sub)}
th,td {padding:12px;border-top:1px solid var(--rule);vertical-align:middle;overflow-wrap:anywhere}
th {font-weight:550;font-size:12px;white-space:nowrap}
th:first-child,td:first-child {width:24%;padding-left:24px}
th:nth-child(2) {width:17%}
th:nth-child(3) {width:15%}
th:nth-child(4) {width:14%}
th:nth-child(5) {width:17%}
th:nth-child(6) {width:8%}
th:last-child,td:last-child {width:5%;text-align:center;padding-inline:2px 13px}
tbody tr {cursor:pointer}
tbody tr:hover,tbody tr:focus-within {background:#f8faff}
tbody tr:last-child td:first-child {border-radius:0 0 0 14px}
tbody tr:last-child td:last-child {border-radius:0 0 14px}
td {height:84px;font-size:13px}
td strong {font-size:14px;font-weight:610}
.task-link {padding:0;gap:12px;text-align:left;justify-content:flex-start;flex-wrap:wrap}
.task-link:hover:not(:disabled) {background:none;color:var(--brand)}
.reason {color:var(--sub);font-size:13px}
.state small {display:block;margin-top:4px}
.blue {--tone:#1c58c9;--tint:#eaf2ff;--line:#7398de;--shape:50%}
.violet {--tone:#6d3abd;--tint:#f3ecff;--line:#a98bd6;--shape:2px}
.cyan {--tone:#006f76;--tint:#e0f6f6;--line:#54a4a5;--shape:2px}
.amber {--tone:#915510;--tint:#fff2db;--line:#c39b56}
.pink {--tone:#a3356a;--tint:#fdebf3;--line:#c778a0}
.neutral {--tone:#526478;--tint:#eff2f6;--line:#8092a8}
.identity {display:inline-flex;gap:7px;justify-content:center;font-size:13px;line-height:20px;letter-spacing:.1px;font-weight:650;color:var(--tone);background:var(--tint);border-radius:6px;padding:4px 9px;white-space:nowrap}
.identity i {width:10px;height:10px;background:var(--tone);border-radius:var(--shape,0);flex:none}
.violet.identity i {transform:rotate(45deg);width:9px;height:9px}
.amber.identity i {clip-path:polygon(50% 0,100% 100%,0 100%);width:11px}
.pink.identity i {clip-path:polygon(25% 0,75% 0,100% 50%,75% 100%,25% 100%,0 50%)}
.neutral.identity i {background:none;border:1.5px dashed;border-radius:50%}
.flag {width:fit-content;gap:5px;font-size:13px;font-weight:550;white-space:nowrap}
.running {color:#1c5ec5}
.waiting,.pending {color:var(--pause)}
.dispatched {color:var(--brand)}
.alert,.returned,.attention {color:var(--danger)}
.done {color:var(--ok)}
.unknown {color:var(--sub)}
.pin {padding:6px;color:#778699;width:34px}
.pin[aria-pressed=true] {color:var(--brand);background:var(--wash)}
.pin[aria-pressed=true] svg {fill:currentColor}
.note {gap:8px;font-size:13px;margin:16px 4px}
.note.attention {color:var(--danger)}
.empty {display:grid;justify-items:center;text-align:center;gap:10px;padding:12vh 18px;color:var(--muted);border-top:1px solid var(--rule)}
.empty h2 {color:var(--ink);margin-top:6px}
.empty button {margin-top:8px}
/* 团队矩阵与流程使用相同的步骤节点。 */
.matrix-head,.matrix-row {display:grid;grid-template-columns:1.05fr;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:14px;padding:14px 20px}
.matrix-head,.lane-head {background:#f7f9fb;color:var(--sub);font-size:13px;border-radius:14px 14px 0 0}
.matrix-head b {font-weight:550}
.matrix-row {border-top:1px solid var(--rule);align-items:start}
.matrix-row>button {display:grid;text-align:left;justify-items:start;justify-content:start;gap:7px}
.matrix-row>button strong {font-weight:600}
.cell {min-width:0;display:grid;gap:8px}
.no-record {font-size:12px;color:var(--muted);padding:12px 0}
.node {display:flex;width:100%;align-items:flex-start;flex-direction:column;text-align:left;border:1px solid var(--border);border-left:3px solid var(--tone);border-radius:8px;background:var(--paper);position:relative;z-index:2;padding:8px 12px;gap:3px;line-height:1.45;box-shadow:0 1px 4px #142f5009}
.node.special {border-style:dashed}
.node:hover:not(:disabled),.edge:hover:not(:disabled),.quick button:hover:not(:disabled) {background:var(--tint);border-color:var(--tone)}
.node strong {font-size:14px;font-weight:610}
.node .actor {color:var(--sub);font-size:12px;overflow-wrap:anywhere}
.node-meta {gap:8px;width:100%;flex-wrap:wrap}
.node .flag,.node time,.node small {font-size:12px}
.node time {margin-left:auto}
.node.pulse {animation:breathe 2.8s ease-in-out infinite;background:var(--tint)}
@keyframes breathe {0%,100% {box-shadow:0 0 0 1px var(--tint)} 50% {box-shadow:0 0 0 4px color-mix(in srgb,var(--tone) 16%,transparent)}}
.flow-tools,.rail {gap:8px}
.flow-tools {position:sticky;top:0;z-index:7;background:var(--ground);justify-content:space-between;flex-wrap:wrap;padding-block:8px;margin:-8px 0 6px}
.snapshot {color:var(--pause);font-size:12px}
.flow-tools~.tracks :is(button,.node) {scroll-margin-top:112px}
.rail {max-width:100%;overflow-x:auto;position:relative;padding:5px;margin:-5px;scrollbar-width:thin}
.rail button {background:white;border:1px solid var(--border);min-height:36px;padding:6px 13px}
.rail button[aria-current] {border-color:var(--brand);box-shadow:0 0 0 1px var(--brand)}
.tracks {display:grid;gap:18px;align-items:start}
.tracks.dual {grid-template-columns:repeat(2,minmax(0,1fr))}
.track {min-width:0}
.track-head {padding:18px 22px}
.track-title,.summary,.quick {flex-wrap:wrap;gap:10px}
.track-title .flag {margin-left:3px}
.jump {margin-left:auto;font-size:13px;color:var(--sub);min-height:30px}
.summary {color:var(--sub);font-size:13px;margin-top:9px}
.summary span {padding-left:10px;border-left:1px solid var(--border)}
.quick {margin-top:10px}
.quick b {font-size:12px;color:var(--sub)}
.quick .loc-running {color:var(--ok);background:#edf9f3;border-color:#b4e4d3}
.quick .loc-alert {color:var(--danger);background:#fff5f1}
.quick .loc-waiting,.quick .loc-pending {color:var(--sub);background:var(--ground)}
.gaps summary {cursor:pointer;color:var(--brand)}
.quick button {border:1px solid var(--border);font-weight:450;font-size:12px;min-height:30px;color:var(--tone)}
.lane-head,.lane-row {display:grid;grid-template-columns:84px repeat(var(--columns),minmax(0,1fr))}
.lane-head {position:sticky;top:52px;z-index:5;border:solid var(--border);border-width:1px 0;border-radius:0}
.lane-head span {text-align:center;padding:11px 2px;font-weight:550}
.map {position:relative;border-radius:0 0 14px 14px}
.lane-row {align-items:stretch}
.lane-row time {justify-self:center;align-self:center;font-size:12px}
.slot {display:flex;align-items:center;justify-content:center;flex-direction:column;border-left:1px dashed #d9e1eb;gap:7px;padding:18px 14px}
.slot:nth-child(odd) {background:#f8fafc88}
.slot .node {max-width:210px}
.lines {position:absolute;inset:0;pointer-events:none;z-index:1}
.lines svg {display:block;overflow:visible}
.line {stroke:var(--line);stroke-width:1.7}
.dashed {stroke-dasharray:5 4}
.hit {stroke:transparent;stroke-width:16;cursor:pointer;pointer-events:stroke}
.hit:hover {stroke:var(--tone);stroke-opacity:.14}
.label {position:absolute;z-index:3;transform:translate(-50%,-50%)}
.edge {border:1px solid var(--line);background:white;color:var(--tone);font-size:12px;padding:2px 8px;gap:4px;min-height:26px;white-space:nowrap}
.edge.special {border-style:dashed;background:var(--tint)}
.transit {position:absolute;left:0;top:0;z-index:4;border-radius:50%;width:11px;height:11px;box-shadow:0 0 0 3px white;background:var(--tone);pointer-events:none}
.gap {margin:0 20px 16px}
.chronology {list-style:none;padding:18px 22px;border-top:1px solid var(--border)}
.chronology li {display:grid;grid-template-columns:52px minmax(0,1fr);align-items:end;gap:8px;margin-bottom:12px}
.chronology li>time {align-self:end;margin-bottom:28px}
.chronology .edge {margin:0 6px 6px 0}
.chronology .node {padding:10px 14px}
.chronology .node .node-meta {width:auto;position:absolute;right:14px;bottom:12px}
.chronology .node strong {padding-right:130px}
dialog {border:1px solid var(--border);box-shadow:0 30px 100px #0b213833;border-radius:16px;padding:0;width:min(450px,93vw);max-height:90dvh;color:var(--ink);overscroll-behavior:contain}
dialog::backdrop {background:#14274055}
.detail-head,.detail-foot {gap:12px;padding:14px 22px}
.detail-head {border-bottom:1px solid var(--rule);font-weight:600}
.detail-head button {margin-left:auto;padding:6px;color:var(--sub)}
.detail-body {padding:22px}
.detail-body h2 {font-size:21px;margin:5px 0 18px}
.detail-body dl {display:grid;grid-template-columns:100px 1fr;gap:12px;margin:15px 0 22px}
.detail-body dt,.detail-body p.muted {color:var(--muted);font-size:13px}
.detail-body p.muted {margin-top:5px}
.excerpt {background:#f3f6fa;padding:14px 16px;border-radius:10px}
.excerpt b {font-size:13px}
.excerpt p {margin-top:6px;line-height:1.7}
.related {width:100%;justify-content:flex-start;font-size:13px;gap:10px}
.related .ic {margin-left:auto}
.detail-foot {border-top:1px solid var(--rule);justify-content:space-between}
@container (max-width:1199px) {
  .frame {width:95%}
  .mast {gap:14px}
  nav {gap:5px}
  nav button {padding-inline:10px}
  td,th {padding-inline:8px}
  td:first-child,th:first-child {padding-left:15px}
  .filters button {padding-inline:9px}
  .matrix-row,.matrix-head {gap:10px;padding-inline:12px}
}
@container (max-width:999px) {
  .mast {flex-wrap:wrap;gap:10px;padding-top:14px}
  .sync {margin-left:auto}
  nav {order:4;width:100%;height:45px;justify-content:space-around}
  nav button {flex:1}
  .toolbar {padding:12px 14px}
  .matrix-head {display:none}
  .matrix-row {display:grid;grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr));padding:16px}
  .matrix-row>button {grid-column:1/-1;display:flex;gap:10px;flex-wrap:wrap}
  .cell::before {content:attr(data-label);color:var(--muted);font-size:12px}
  .matrix-row:first-of-type {border-top:0}
  .heading {margin-bottom:15px}
  table,tbody,td {display:block}
  thead {position:absolute;height:1px;width:1px;overflow:hidden;clip-path:inset(50%)}
  tbody tr {display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px 12px;padding:18px;position:relative;border-top:1px solid var(--border)}
  tbody tr td,tbody tr td:first-child,tbody tr td:last-child {padding:0;border:0;height:auto;width:auto}
  td:first-child {grid-column:1/3}
  td:last-child {position:absolute;right:14px;top:14px}
  td.state {padding-right:32px}
  td[data-label]::before {content:attr(data-label);display:block;color:var(--muted);font-size:12px;margin-bottom:2px}
  td.reason {grid-row:3;grid-column:1/-1}
}
@container (max-width:699px) {
  .frame {width:calc(100% - 28px)}
  .brand {font-size:17px;gap:6px}
  .brand img {width:24px;height:24px}
  .project {padding-left:8px;gap:0}
  .project>.ic {display:none}
  .project select {font-size:13px}
  .sync {font-size:11px;gap:5px}
  .sync time {font-size:11px}
  .mast {gap:6px}
  nav {height:46px}
  nav button {gap:5px;font-size:13px;white-space:nowrap;padding-inline:3px}
  .tools {padding:10px 0;gap:6px;flex-wrap:wrap;font-size:12px}
  .tools .choice {margin-left:0}
  .sample span {display:none}
  .motion {gap:5px}
  main {padding-top:6px}
  h1 {font-size:22px}
  h1 small {font-size:13px}
  .heading {gap:10px}
  .pinset {flex-wrap:wrap}
  .pinset .primary {font-size:13px;margin-left:1px;min-height:34px;padding:7px 10px}
  .pin-tag {padding-inline:6px;font-size:12px}
  .filters {gap:4px}
  .filters button {padding-inline:8px;min-height:32px}
  .queries {width:100%;gap:6px}
  .search {flex:1;min-width:0}
  .search input {width:100%}
  .queries .choice select {padding-left:2px}
  tbody tr {padding:14px;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr) auto;gap:8px 12px}
  td:first-child,td.state,td.reason {grid-column:1/-1}
  td:first-child {margin-right:38px}
  td:last-child {top:13px;right:12px}
  td.reason {grid-row:4}
  td.state {display:flex;align-items:baseline;gap:12px}
  td[data-label]::before {margin:0}
  td.reason::before {display:inline-block;margin-right:8px}
  .task-link {gap:8px}
  .toolbar {padding:10px;gap:8px}
  .track-head {padding:15px}
  .track-title {gap:8px}
  .track-title h2 {font-size:16px}
  .jump {padding-inline:4px}
  .quick {gap:6px}
  .summary {gap:3px 10px}
  .summary span {border:0;padding:0}
  .chronology {padding:14px 12px}
  .chronology li {grid-template-columns:43px minmax(0,1fr);gap:5px}
  .chronology .node .node-meta {position:static}
  .chronology .node strong {padding:0}
  .chronology .node {padding:8px 10px}
  .gap {margin:0 12px 14px}
  .notice {padding:10px 12px}
  .matrix-row {padding:12px;gap:12px}
  .matrix-row>button {padding:0}
  .matrix-row .node {padding:8px}
  .detail-head,.detail-foot,.detail-body {padding:14px 16px}
  .detail-body dl {grid-template-columns:78px 1fr}
}
@container (max-width:395px) {
  .sync {display:grid;grid-template-columns:8px auto;gap:0 5px}
  .sync time {grid-column:2}
  .motion {max-width:120px}
  .motion span {flex:none}
  .pinset .primary .ic {display:none}
  .matrix-row {grid-template-columns:minmax(0,1fr)}
}
@media (prefers-reduced-motion: reduce) {
  *,*::before,*::after {animation:none!important;transition:none!important;scroll-behavior:auto!important}
  .transit {display:none}
}
.quiet .pulse {animation:none}

/* Host pages may have any width or inherited colour scheme. */
:host {font-variant-numeric:tabular-nums;isolation:isolate}
#app {min-height:220px}
button,span,div,article,section,td,strong,dd,h2 {min-width:0;max-width:100%}
button {overflow-wrap:anywhere}
.brand {flex:none}
.project {max-width:24%;font-size:14px;font-weight:550;gap:8px}
.project span {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
nav button {white-space:nowrap}
.sync {flex:none}
.tools {flex-wrap:wrap}
.notice+.notice {margin-top:8px}
.mast .brand svg {width:28px;height:28px}
.pinset {flex-wrap:wrap}
.pin-tag,.rail button {flex:none}
.identity.neutral {white-space:normal;text-align:left}
td time,.lane-row time,.chronology time {display:block;line-height:1.55;white-space:pre-line;font-size:12px}
th:nth-child(3) {width:16%}
th:nth-child(4) {width:11%}
th:nth-child(6) {width:10%}
td .task-link {width:100%}
td[data-label="执行人 / 待办人"] {white-space:pre-line}
td small {display:block}
.matrix-head,.matrix-row {grid-template-columns:minmax(0,1.05fr) repeat(4,minmax(0,1fr))}
.cell {grid-template-columns:minmax(0,1fr)}
.lane-head span {overflow-wrap:anywhere}
.slot {min-width:0;padding-block:15px}
.slot .edge {z-index:3}
.edge {white-space:normal;overflow-wrap:anywhere;text-align:left}
.node.letter {background:var(--tint);border-color:var(--line);color:var(--tone)}
.node.letter strong,.node.event strong {font-size:13px}
.node.event {border-left-color:#975913}
.node .caption {font-weight:400;font-size:12px;color:var(--sub)}
.chronology .node .node-meta {position:static;width:100%}
.chronology .node strong {padding:0}
.chronology li {align-items:start}
.chronology li>time {align-self:start;margin:8px 0 0;font-size:12px}
.chronology li:last-child {margin-bottom:0}
.chronology .edge {max-width:100%}
.location {display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 0 12px}
.location button {color:var(--brand);font-size:13px}
.meta {border-top:1px solid var(--rule);padding:14px 22px;color:var(--sub);font-size:13px}
.meta h3 {margin:0 0 8px;color:var(--ink)}
.meta p+p {margin-top:6px}
.meta .flag {display:inline-flex;margin-right:8px}
.meta+.meta {padding-top:12px}
.track .gaps {padding:0 22px 14px;font-size:12px;color:var(--muted)}
.gaps strong {font-weight:600;color:var(--pause)}
.detail-body dl {grid-template-columns:88px minmax(0,1fr);gap:8px 10px}
.detail-body .related {border:1px solid var(--border);margin:5px 0;justify-content:flex-start;text-align:left;flex-wrap:wrap}
.related[aria-pressed=true] {background:var(--wash);border-color:var(--brand);color:var(--brand)}
.detail-body .attempt {padding:8px 14px;background:var(--ground);border-radius:8px}
.attempt dl {margin:6px 0}
.detail-body .notice {margin-bottom:14px}
dialog {background:white;max-height:min(90dvh,840px);width:min(500px,94vw);overflow-wrap:anywhere}
dialog .detail-head,dialog .detail-foot {background:white;position:sticky;z-index:5}
dialog .detail-head {top:0}
dialog .detail-foot {bottom:0}
dialog button {scroll-margin-block:80px}
.rail {max-width:100%}
.rail .identity {white-space:nowrap}
.rail button {max-width:none}
.flow-tools:has([data-fresh]) {flex-wrap:nowrap}
.flow-tools [data-fresh] {flex:none;max-width:49%;font-size:12px;color:var(--brand);padding:3px 7px}
.lane-head {top:52px}
.lines .hit {pointer-events:stroke}
.transit {margin:-5px}
.quick button {overflow-wrap:anywhere;white-space:normal;text-align:left}
.note {align-items:baseline}
@container (max-width:1199px) {
  .mast {gap:11px}
  nav button {padding-inline:7px}
  .project {max-width:21%}
}
@container (max-width:999px) {
  .matrix-row {grid-template-columns:repeat(2,minmax(0,1fr))}
  .project {max-width:43%}
  tbody tr td:first-child,tbody tr td:last-child {width:auto}
}
@container (max-width:699px) {
  .frame {width:calc(100% - 24px)}
  .mast .brand svg {width:23px;height:23px}
  .project {max-width:52%}
  .mast .sync {font-size:12px}
  .mast nav button {padding-inline:2px}
  .tools .sample {font-size:12px}
  .pinset .pin-tag {padding-inline:6px}
  .meta,.track .gaps {padding-inline:14px}
  .track-head .quick {align-items:stretch}
  .quick button {justify-content:flex-start}
  .chronology li>time {font-size:11px}
  td.state {flex-wrap:wrap;gap:3px 9px;padding:0}
  .state small {margin-top:0}
  .chronology li {grid-template-columns:51px minmax(0,1fr)}
  .detail-body dl {grid-template-columns:71px minmax(0,1fr)}
  .detail-head,.detail-foot {flex-wrap:wrap;gap:6px}
}
@container (max-width:395px) {
  .matrix-row {grid-template-columns:minmax(0,1fr)}
  .mast .sync {display:flex;flex-basis:100%;margin:4px 5px}
  .mast nav button {font-size:12px}
  .queries {flex-wrap:wrap}
  .queries .search {min-width:100px}
  .heading h1 {flex-wrap:wrap}
}
@container (max-width:310px) {
  .mast nav button .ic {display:none}
  .frame {width:calc(100% - 16px)}
  .brand {font-size:14px}
  .chronology li {display:block}
  .chronology li>time {white-space:normal;margin:6px 0}
}
/* Team view. The same grid drives the local panel and both desktop hosts. */
.graph-switch {display:flex;gap:2px;padding:3px;background:#e9eef5;border-radius:10px}
.graph-switch button {font-size:13px;color:#5a6780;min-height:29px;padding:4px 11px}
.graph-switch button[aria-pressed=true]{background:white;color:#1b3655;box-shadow:0 1px 4px #2f425921;font-weight:600}
.team-map{container-type:inline-size;overflow:hidden;background:white}
.team-map .track-head{padding:18px 24px 15px}
.team-map .track-title h2{min-width:0;max-width:min(100%,560px);text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.team-map .flow-pair{flex-wrap:wrap}
.team-map .replay-label,.history .flow-now b{font-size:13px;color:#7049ca;font-weight:600}
.history .network .seat.lit{--agent:#7243cf;--back:#ede6ff;background:linear-gradient(115deg,#f7f3ff,#fff);border-color:#9862ea;box-shadow:0 0 0 4px #955bee18,0 0 20px #7f54d722}
.history .lit .seat-light,.history .map-footer i{background:#8154e6;box-shadow:0 0 0 3px #ede6ff}
.history .wires .hot{stroke:#b592fa}
.history .wires .beam{stroke:#8154e6;filter:drop-shadow(0 0 3px #7d52ed77)}
.history .map-footer .link-sample::before{background:linear-gradient(90deg,#d6c5fa,#8154e6)}
.await-reply{padding:9px 12px;background:#e0f6ef;color:#08664c;border-radius:9px;font-size:13px}
.team-map .accepted{margin-left:auto;color:var(--sub);font-size:13px;font-variant-numeric:tabular-nums}
.accepted b{font-size:16px;color:var(--ink)}
.team-map .flow-now {display:flex;align-items:center;flex-wrap:wrap;gap:7px 12px;margin-top:8px;color:#4e627a;font-size:13px}
.flow-now b{font-weight:550;color:var(--muted)}
.flow-now .flow-pair{display:inline-flex;align-items:center;gap:6px;color:#263c5a;font-weight:590}
.flow-sub {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:45%;color:#596780}
.team-map .quick .return-flow {margin-left:auto;color:var(--tone);border:0;min-height:26px;padding:3px 8px;border-radius:7px;background:var(--tint)}
.network{position:relative;isolation:isolate;display:grid;gap:clamp(45px,6cqw,65px);background:radial-gradient(#bfd0e555 .85px,transparent 1.1px) 50% 50%/15px 15px,linear-gradient(156deg,#f8fbff,#f8faff 52%,#f2f8fd);padding:clamp(22px,4cqw,36px) clamp(19px,5cqw,54px) clamp(28px,5cqw,46px)}
.leaders,.crew{width:100%;max-width:816px;display:grid;align-items:center;justify-items:center;justify-self:center;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(36px,5cqw,54px) clamp(18px,5cqw,66px)}
.crew{gap:26px clamp(18px,5cqw,66px)}
.crew.col-2{grid-template-columns:repeat(2,minmax(0,1fr));max-width:580px}
.crew.col-1{grid-template-columns:1fr}
.network .seat{--agent:#078075;--back:#dff6ef;position:relative;display:flex;width:min(100%,214px);height:78px;justify-content:flex-start;text-align:left;gap:12px;padding:12px 15px;border:1px solid #d2deeb;border-radius:15px;background:#fff;color:#20344f;box-shadow:0 2px 3px #20345006,0 5px 14px #20345009;transition:box-shadow .2s,border-color .2s}
.network .seat:hover:not(:disabled){background:#fff;border-color:var(--agent);box-shadow:0 4px 13px #25365619}
.seat-text {display:grid;gap:3px;flex:1}
.seat-text strong,.seat-text small{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.seat-text strong{font-size:15px;line-height:1.5;font-weight:640}
.seat-text small{line-height:1.45;color:#657691}
.network .emblem{display:grid;place-items:center;flex:none;width:38px;height:38px;border-radius:12px;background:var(--back);color:var(--agent)}
.network .seat-user{--agent:#4875c9;--back:#eaf2ff;grid-column:1;grid-row:1;width:min(135px,100%);height:60px}
.network .seat-agent{--agent:#7049ca;--back:#f0eaff;grid-column:2;grid-row:1}
.network .seat-planner{--agent:#bd700d;--back:#fff1d6;grid-column:2;grid-row:2}
.network .seat-review{--agent:#3469c7;--back:#e8f1ff;grid-column:3;grid-row:2}
.network .leaders:not(:has(.seat-planner)) .seat-review{grid-row:1}
.network .leaders.with-advisors .seat-review{grid-row:2;grid-column:1}
.network .advisors{display:grid;gap:12px;grid-column:3;grid-row:1;justify-items:center;width:100%}
.network .seat-advisor{--agent:#9640ab;--back:#f7e9fc}
.network .seat-text{min-width:0}
.network .seat.lit {--agent:#047d60;--back:#d3f5e9;background:linear-gradient(115deg,#f1fff9,#fff);border-color:#20b28c;box-shadow:0 0 0 4px #2eb98b18,0 0 22px #28bc8929,0 3px 12px #1375530d}
.lit .seat-text small{color:var(--agent);font-weight:580}
.seat-light{position:absolute;right:10px;top:10px;width:8px;height:8px;border-radius:50%;background:#0bb489;box-shadow:0 0 0 3px #d8f6ee}
.sent .seat-light{background:#4383df;box-shadow:0 0 0 3px #deedff}
.attention .seat-light{background:#cb5c35;box-shadow:0 0 0 3px #fff0dc}
.network .seat.attention{border-color:#db8b67;background:#fff8f6}
.wires{position:absolute;inset:0;z-index:-1;pointer-events:none;overflow:visible}
.wires .link,.wires .beam {stroke-linecap:round;stroke-linejoin:round;fill:none;stroke-width:1.6;stroke:#adbed3}
.wires .recent{stroke:#8f78d3;stroke-width:2}
.wires .special-link{stroke-dasharray:5 5}
.wires .advice{stroke:#9675d7;stroke-width:1.8}
.wires .reserved{stroke:#ce891a;stroke-dasharray:4 5;stroke-width:2}
.wires .pending{stroke:#4278d3;stroke-width:2}
.wires .reviewed{stroke:#87a6cf}
.wires .hot{stroke:#58c9ae;stroke-width:2.6}
.wires .beam{stroke:#009e75;stroke-width:3.2;stroke-dasharray:10 90;filter:drop-shadow(0 0 3px #09ae8b80)}
.animate .beam{animation:skylore-beam 1.9s infinite linear}
.animate .lit .seat-light{animation:skylore-glow 2.2s ease-out infinite}
@keyframes skylore-beam{from{stroke-dashoffset:10}to{stroke-dashoffset:-90}}
@keyframes skylore-glow{0%,28%{box-shadow:0 0 0 3px #12b37d2b}90%,100%{box-shadow:0 0 0 9px #12b37d00}}
.map-footer{display:flex;flex-wrap:wrap;align-items:center;gap:8px 18px;padding:12px 24px;color:#607189;font-size:12px;border-top:1px solid var(--rule)}
.map-footer span{display:flex;align-items:center;gap:7px}
.map-footer i{background:#0ab386;border-radius:50%;width:7px;height:7px}
.map-footer .link-sample::before{content:"";width:20px;height:2px;background:linear-gradient(90deg,#9bd9cc,#00a782)}
.map-footer .last-sample::before{content:"";width:20px;height:2px;background:#8f78d3}
.map-footer .booking-sample::before{content:"";width:20px;border-top:2px dashed #ce891a}
.relations{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,315px),1fr));gap:7px;padding:10px 14px;border-top:1px solid var(--rule)}
.relation,.audit-line{--tint:#3364b3;--wash:#eef5ff}
.relation.consult{--tint:#7550ac;--wash:#f3edff}
.audit-log{display:grid;gap:5px}
.audit-line{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;color:var(--tint);background:var(--wash);font-size:12px;border-radius:9px;overflow-wrap:anywhere}
.audit-line b{white-space:nowrap}
:is(.audit-line,.relation):is(.reserved,.revise,.alert){--tint:#91570a;--wash:#fff4dd}
:is(.audit-line,.relation):is(.running,.pass){--tint:#147359;--wash:#e5f8f0}
.relations .relation{justify-content:flex-start;gap:8px;text-align:left;font-size:12px;border:1px solid #dfe7f1;border-radius:10px;padding:7px 9px;min-height:36px}
.relations .relation:hover{border-color:var(--tint);background:var(--wash)}
.relation span,.relation small{white-space:nowrap;color:var(--tint);font-size:11px}
.relation span{font-weight:590;border-radius:6px;padding:3px 6px;background:var(--wash)}
.relation small{margin-left:auto}
.relation b{font-weight:530;overflow-wrap:anywhere;line-height:1.45}
.relation svg{display:inline-block;vertical-align:-2px;color:#7384a1}
@container (max-width:360px){.relations{padding:8px}.relations .relation{gap:5px;flex-wrap:wrap}.relation b{flex:1}}
.map-footer button{min-height:26px;font-size:12px;color:var(--brand);margin-left:auto}
.conversations{width:min(556px,94vw);max-height:85dvh}
.conversations .detail-body{background:#f7f9fc;padding:16px 20px}
.conversations .detail-body h2{margin:0;color:var(--ink);font-size:19px}
.conversations .chat-status{margin:4px 0 16px;color:var(--sub);font-size:13px}
.chat-log{display:grid;gap:12px}
.talk{border:1px solid #dbe4f1;border-radius:13px;padding:12px 14px;background:white;line-height:1.65}
.talk.out{background:#eef5ff;border-color:#dce8fc}
.talk header{background:transparent;display:flex;flex-wrap:wrap;gap:4px 7px;align-items:center;color:#546885;font-size:12px;border:0;margin-bottom:6px}
.talk strong{font-size:13px;color:#24416b}
.talk time{margin-left:auto;font-size:11px}
.talk p{white-space:pre-wrap;font-size:14px;overflow-wrap:anywhere}
@container (max-width:780px){
 .network{padding:24px 18px 32px;gap:44px}
 .leaders,.crew{column-gap:20px}
 .network .seat{height:78px;padding:10px;gap:8px}
 .network .emblem{width:30px;height:30px;border-radius:9px}
 .seat-text strong{font-size:13px}
 .team-map .track-head{padding:14px 16px}
 .map-footer{padding:9px 14px;gap:7px 12px}
}
@container (max-width:600px){
 .network{padding:20px 12px 24px;gap:38px}
 .leaders,.crew{column-gap:16px}
 .network .seat{height:95px;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:5px;padding:6px}
 .seat .seat-text{max-width:100%;flex:none;gap:1px}
 .crew.col-3{grid-template-columns:repeat(2,minmax(0,1fr))}
 .seat-text strong{font-size:12px}
 .seat-text small{font-size:11px}
 .graph-switch button{font-size:12px;min-height:25px;padding:4px 8px}
 .team-map .track-title{gap:6px}
 .team-map .track-title h2{font-size:15px}
 .team-map .accepted{font-size:12px}
 .flow-sub{max-width:100%}
 .map-footer .tip{display:none}
}
@container (max-width:405px){
 .network .seat{height:100px;padding:4px}
 .network .seat-text strong {white-space:normal;line-height:1.2}
 .network .seat-text small {font-size:10px}
 .map-footer{gap:6px;padding:8px}
 .flow-now .flow-sub{order:5;white-space:normal}
 .graph-switch button .ic,.graph-switch button svg{display:none}
 .team-map .flow-now{gap:5px;font-size:12px}
 .seat-light {right:5px;top:5px}
}
.docked {position:relative;height:100%;overflow:hidden}
.docked #app,.docked dialog[open] {height:100%;overflow:auto;overscroll-behavior:contain}
.docked:has(dialog[open]) #app {visibility:hidden}
.docked dialog[open] {position:absolute;inset:0;margin:0;width:100%;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none}
.docked .skip:focus {position:absolute}
.docked .frame {width:calc(100% - 24px)}
.docked .brand,.docked .sample {display:none}
.docked .mast {gap:4px 10px;min-height:0;padding:8px 0 0;flex-wrap:wrap}
.docked .mast .project {flex:1;min-width:0;margin:0}
.docked .mast .sync {display:flex;flex:0 0 auto;margin:0;font-size:11px}
.docked .mast nav {order:3;width:100%;height:36px;gap:6px}
.docked .mast nav button {flex:1;white-space:nowrap;font-size:12px;min-height:32px}
.docked .tools {min-height:0;padding:6px 0}
.docked .motion {font-size:11px}
.docked .heading {margin:4px 0 10px;gap:6px}
.docked .heading h1 {font-size:16px}
.docked .detail-body,.docked .detail-head,.docked .detail-foot {padding:12px 16px}
`
