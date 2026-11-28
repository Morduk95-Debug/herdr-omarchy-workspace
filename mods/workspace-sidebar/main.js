import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import {
  agents, appHome, checking, exec, focused, layout, nextCommand, notify,
  openOverlay, panes, props, run, setAgentOrder, setShared, shared, spaces, terminals, theme, window,
} from "herdr";
import { codexArgv } from "./agent_defaults.js";

const CHROME = "mods/workspace-chrome";
const CODEX = { key: "codex", icon: "icons/codex.svg", tint: false, name: "Codex" };
const SESSION_ID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
const STATUS = { working: "In esecuzione", blocked: "In attesa di intervento", done: "Completata" };
const SESSION_BINDINGS = "workspace.session-bindings";

const omarchy = () => shared("layout") === "omarchy-workspace" || Boolean(props()?.omarchy);
const corner = normal => omarchy() ? 0 : normal;

function provider(program) {
  const key = program?.key;
  return key === "codex" ? "codex" : key === "claude" || key === "claude-code" ? "claude" : null;
}

function tokens(amount) {
  if (!Number.isFinite(amount)) return "—";
  const units = amount >= 1e9 ? [1e9, "mld"] : amount >= 1e6 ? [1e6, "M"]
    : amount >= 1e3 ? [1e3, "k"] : [1, ""];
  return String(Math.round(amount / units[0] * 10) / 10).replace(".", ",") + units[1];
}

function explicitSession(term, kind) {
  const argv = (term.foreground?.argv?.length ? term.foreground.argv : term.argv) ?? [];
  if (!Array.isArray(argv)) return null;
  const marker = kind === "codex" ? "resume" : "--resume";
  const index = argv.indexOf(marker);
  if (index < 0) return null;
  const raw = argv[index + 1] ?? "";
  const id = raw.match(SESSION_ID)?.[0];
  return id === raw ? id.toLowerCase() : null;
}

function savedSet(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) ?? "[]")); }
  catch { return new Set(); }
}

function toggleSaved(set, key, value) {
  if (set.has(value)) set.delete(value);
  else set.add(value);
  localStorage.setItem(key, JSON.stringify([...set]));
}

function glyph(name, size = 15) {
  return svg(`${CHROME}/${name}.svg`).size(size).flex_none();
}

function programIcon(program, color) {
  if (!program?.icon) return glyph("terminal", 14).text_color(color);
  return program.tint
    ? svg(program.icon).size(15).flex_none().text_color(color)
    : image(program.icon).size(15).flex_none();
}

function normalize(value) {
  return (value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

function activate(element, action) {
  return element.tab_index(0).on_click(action).on_key_down((event, cx) => {
    if (!["enter", "space"].includes(event.key)) return;
    cx.stop_propagation();
    action(event, cx);
  });
}

function collectTabs(spaces, panes, agents) {
  const panesByTab = new Map();
  const agentsByTab = new Map();
  for (const pane of panes) {
    if (!panesByTab.has(pane.tab)) panesByTab.set(pane.tab, []);
    panesByTab.get(pane.tab).push(pane);
  }
  for (const agent of agents) {
    if (!agentsByTab.has(agent.tab)) agentsByTab.set(agent.tab, []);
    agentsByTab.get(agent.tab).push(agent);
  }
  const tabs = new Map();
  for (const project of spaces) {
    for (const tab of project.tabs) {
      const members = agentsByTab.get(tab.id) ?? [];
      const tabPanes = panesByTab.get(tab.id) ?? [];
      const lead = members.find(agent => agent.focused)
        ?? members.find(agent => agent.status === "working") ?? members[0];
      const primary = lead ?? tabPanes.find(pane => pane.terminal);
      const title = primary?.title?.trim();
      const usefulTitle = title && title !== primary?.program?.name && title !== lead?.address
        && !title.startsWith("/") && title !== "~";
      tabs.set(tab.id, {
        key: `tab:${tab.id}`, tab: tab.id, space: project,
        name: tab.named ? tab.name : (omarchy() && lead && usefulTitle ? title : null)
          ?? `${primary?.program?.name ?? "Scheda"} · ${tab.index}`,
        active: project.active && tab.active,
        status: omarchy() && lead ? lead.status
          : members.some(agent => agent.status === "working") ? "working" : tab.status,
        program: primary?.program,
        terminal: lead?.address ?? tabPanes.find(pane => pane.terminal)?.terminal,
        members,
      });
    }
  }
  return tabs;
}

function resumedThreads(terminals, panes, tabs, bindings) {
  const tabByTerminal = new Map(panes.map(pane => [pane.terminal, pane.tab]));
  const resumed = new Map();
  for (const term of terminals) {
    if (provider(term.program) !== "codex") continue;
    const tab = tabs.get(tabByTerminal.get(term.address));
    if (!tab) continue;
    const data = bindings?.[term.address];
    const id = (data?.created === term.created_ms ? data?.session : null) ?? explicitSession(term, "codex");
    if (id && (tab.active || !resumed.has(id))) resumed.set(id, { ...tab, terminal: term.address });
  }
  return resumed;
}

export default class WorkspaceSidebar extends View {
  init(_props, cx) {
    if (props()?.header) return;
    this.catalog = { pinned: [], projects: [] };
    this.metrics = { codex: {}, active: {} };
    this.pins = savedSet("tab-pins");
    this.extraPins = savedSet("codex-pins");
    this.hiddenPins = savedSet("hidden-codex-pins");
    this.expanded = savedSet("expanded-projects");
    this.running = localStorage.getItem("running-only") === "true";
    this.opening = new Map();
    this.input = InputState.new({ placeholder: "Cerca chat o progetto" });
    this.input.on("change", (_event, cx) => cx.notify());
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(30000, cx => {
      if (window()?.visible && window()?.active) this.refresh(cx);
    });
    if (omarchy()) cx.timer.every(8000, cx => {
      if (window()?.visible) this.refreshMetrics(cx);
    });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "running") this.setRunning(!this.running, cx);
        if (command === "refresh") this.refresh(cx);
        if (command === "pin-current") {
          const current = this.model().all.find(row => row.active);
          if (current) this.togglePin(current, cx);
        }
      }
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const result = await exec("python3", [`${appHome()}/mods/workspace-sidebar/codex_catalog.py`], { timeout: 6000 });
        if (result.code !== 0) throw new Error("Codex catalog could not be read");
        this.catalog = JSON.parse(result.stdout);
        this.catalogError = false;
        if (omarchy()) this.refreshMetrics(cx);
      } catch {
        this.catalogError = true;
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  refreshMetrics(cx) {
    if (this.loadingMetrics || checking() || !omarchy()) return;
    const query = normalize(this.input.value());
    const histories = this.catalog.projects.flatMap(project =>
      this.expanded.has(`project:${project.id}`) || (query && normalize(project.name).includes(query))
        ? project.chats : query ? project.chats.filter(chat => normalize(chat.name).includes(query)) : []);
    const codex = [...new Set([...this.catalog.pinned, ...histories].map(chat => chat.id))];
    const live = terminals().flatMap(term => {
      const kind = provider(term.program);
      if (!kind || term.state === "finished" || !/^t[a-z0-9]+$/.test(term.address)) return [];
      return [{
        address: term.address, provider: kind, created: term.created_ms,
        pid: term.foreground?.pid ?? term.pid, session: explicitSession(term, kind),
      }];
    });
    this.loadingMetrics = true;
    cx.spawn(async cx => {
      try {
        const result = await exec("python3", ["-I", `${appHome()}/mods/workspace-sidebar/session_metrics.py`,
          JSON.stringify({ codex, terminals: live })], { timeout: 15000 });
        if (result.code !== 0) return;
        this.metrics = JSON.parse(result.stdout);
        const bindings = Object.fromEntries(Object.entries(this.metrics.active).map(([address, entry]) =>
          [address, { session: entry.session, provider: entry.provider, created: entry.created, pid: entry.pid }]));
        if (JSON.stringify(shared(SESSION_BINDINGS) ?? {}) !== JSON.stringify(bindings)) {
          setShared(SESSION_BINDINGS, bindings);
        }
      } catch {
        // Keep the last valid counters while a process or transcript is unavailable.
      } finally {
        this.loadingMetrics = false;
        cx.notify();
      }
    });
  }

  model() {
    const live = spaces();
    const livePanes = panes();
    const liveAgents = agents();
    const tabs = collectTabs(live, livePanes, liveAgents);
    const liveTerminals = terminals();
    const resumed = resumedThreads(liveTerminals, livePanes, tabs, this.metrics.active);
    const desktopPins = new Set(this.catalog.pinned.map(chat => chat.id));
    const claimedSpaces = new Set();
    const projects = [];
    const desktop = new Map();
    const pinned = [];
    const all = new Map();
    const add = row => { all.set(row.key, row); return row; };

    const fromCodex = (chat, project) => {
      const tab = resumed.get(chat.id.toLowerCase());
      const row = {
        ...tab, key: `codex:${chat.id}`, name: chat.name, chat, project,
        program: CODEX, members: tab?.members ?? [],
        pinned: !this.hiddenPins.has(chat.id) && (desktopPins.has(chat.id) || this.extraPins.has(chat.id)
          || this.pins.has(tab?.tab) || tab?.members.some(agent => agent.pinned)),
      };
      desktop.set(chat.id, row);
      return add(row);
    };

    const fromTab = id => {
      const row = tabs.get(id);
      return add({ ...row, pinned: this.pins.has(id) || row.members.some(agent => agent.pinned) });
    };

    for (const record of this.catalog.projects) {
      const candidates = live.filter(space => !space.machine && !claimedSpaces.has(space.id)
        && normalize(space.name) === normalize(record.name));
      const liveSpace = candidates.find(space => record.roots.includes(space.folder))
        ?? (candidates.length === 1 ? candidates[0] : null);
      if (liveSpace) claimedSpaces.add(liveSpace.id);
      projects.push({ ...record, key: `project:${record.id}`, live: liveSpace, rows: [] });
    }

    const projectsById = new Map(projects.map(project => [project.id, project]));
    for (const project of projects) {
      for (const chat of project.chats) project.rows.push(fromCodex(chat, project));
    }
    for (const chat of this.catalog.pinned) {
      const row = desktop.get(chat.id) ?? fromCodex(chat, projectsById.get(chat.project));
      if (row.pinned) pinned.push(row);
    }

    const resumedTabs = new Set([...desktop.values()]
      .filter(row => row.tab && tabs.get(row.tab)?.terminal === row.terminal).map(row => row.tab));
    for (const project of projects) {
      const currentRows = project.live?.tabs.filter(tab => !resumedTabs.has(tab.id)).map(tab => fromTab(tab.id)) ?? [];
      project.rows = [...currentRows, ...project.rows];
    }
    for (const space of live) {
      if (claimedSpaces.has(space.id)) continue;
      const rows = space.tabs.filter(tab => !resumedTabs.has(tab.id)).map(tab => fromTab(tab.id));
      projects.push({ key: `space:${space.id}`, name: space.name, live: space, folder: space.folder, rows });
    }
    const loose = [];
    for (const row of desktop.values()) {
      if (row.project) continue;
      const liveProject = row.space && projects.find(project => project.live?.id === row.space.id);
      if (liveProject) liveProject.rows.push(row);
      else loose.push(row);
    }
    if (omarchy()) {
      const byAddress = new Map(liveTerminals.map(term => [term.address, term]));
      const tabByAddress = new Map(livePanes.map(pane => [pane.terminal, tabs.get(pane.tab)]));
      const primary = new Set([...tabs.values(), ...desktop.values()].map(row => row.terminal));
      const focusedTerminal = focused()?.terminal;
      const present = new Map(liveAgents.map(agent => [agent.address, agent]));
      const projectBySpace = new Map(projects.filter(project => project.live)
        .map(project => [project.live.id, project]));
      for (const term of liveTerminals) {
        const kind = provider(term.program);
        if (!kind || term.state === "finished" || primary.has(term.address)) continue;
        const paneAgent = present.get(term.address);
        const status = paneAgent?.status ?? term.status;
        if (!term.parent && !paneAgent && status !== "working" && status !== "blocked") continue;
        let parent = term;
        const seen = new Set();
        while (parent?.parent && !tabByAddress.has(parent.address) && !seen.has(parent.address)) {
          seen.add(parent.address);
          parent = byAddress.get(parent.parent);
        }
        const space = tabByAddress.get(parent?.address)?.space;
        const pane = paneAgent?.pane;
        const name = term.name || paneAgent?.pane_name || term.template
          || (term.title && term.title !== term.address ? term.title : null) || term.program.name;
        const row = add({
          key: `terminal:${term.address}`, terminal: term.address, space, pane, standalone: true,
          name, active: focusedTerminal === term.address, status, program: term.program,
          pinned: paneAgent?.pinned || ["1", "true"].includes(term.labels?.["herdr.pinned"]),
          members: [{ address: term.address }],
        });
        const project = projectBySpace.get(space?.id);
        if (project) project.rows.push(row);
        else loose.push(row);
      }
    }

    const shown = new Set(pinned.map(row => row.key));
    const rows = [...all.values()];
    for (const row of rows) {
      if (row.pinned && !shown.has(row.key)) pinned.push(row);
    }
    if (!checking()) setAgentOrder([...new Set([...pinned, ...rows].flatMap(row => row.members.map(agent => agent.address)))]);
    return { pinned, projects, loose, all: rows };
  }

  setRunning(value, cx) {
    this.running = value;
    localStorage.setItem("running-only", String(value));
    cx.notify();
  }

  togglePin(row, cx) {
    if (row.standalone) {
      run("terminal.pin", { terminal: row.terminal, pinned: !row.pinned });
    } else if (row.chat) {
      if (this.catalog.pinned.some(chat => chat.id === row.chat.id) || this.pins.has(row.tab)
        || row.members.some(agent => agent.pinned)) {
        toggleSaved(this.hiddenPins, "hidden-codex-pins", row.chat.id);
      } else {
        toggleSaved(this.extraPins, "codex-pins", row.chat.id);
      }
    } else {
      if (!row.pinned || this.pins.has(row.tab)) toggleSaved(this.pins, "tab-pins", row.tab);
      if (row.pinned) {
        for (const agent of row.members.filter(agent => agent.pinned)) {
          run("terminal.pin", { terminal: agent.address, pinned: false });
        }
      }
    }
    cx.notify();
  }

  open(row) {
    if (row.standalone) {
      if (row.pane) run("pane.focus", { pane: row.pane });
      else run("terminal.peek", { terminal: row.terminal });
      return;
    }
    if (row.tab) {
      run("tab.select", { id: row.tab });
      return;
    }
    const { chat, project } = row;
    if (!chat?.folder) {
      notify({ title: "Cartella della chat non disponibile", body: "Riapri la cartella di lavoro e aggiorna la sidebar.", level: "warning" });
      return;
    }
    if ((this.opening.get(chat.id) ?? 0) > Date.now()) return;
    this.opening.set(chat.id, Date.now() + 5000);
    const argv = [...codexArgv, "resume", chat.id];
    const target = project?.live ?? spaces().find(space => !space.machine && space.folder === chat.folder);
    if (target) run("tab.new", { name: chat.name, space: target.id, folder: chat.folder, argv });
    else run("space.new", { name: project?.name, tab: chat.name, folder: chat.folder, machine: "", argv });
  }

  status(t, status) {
    if (status === "working") return glyph("spinner", 12).text_color(t.working).spin(900);
    if (status === "blocked" || status === "done") {
      return div().size(7).flex_none().rounded_full().bg(t[status]);
    }
    return div().w(7);
  }

  button(t, id, label, icon, action) {
    return activate(h_flex().id(id).size(29).flex_none().items_center().justify_center()
      .rounded(corner(5)).cursor_pointer().text_color(t.muted)
      .hover(style => style.bg(t.hover).text_color(t.foreground)).tooltip(label).child(glyph(icon)), action);
  }

  row(t, row, nested = false) {
    const kind = row.program?.name ?? (row.chat ? "Codex" : "Scheda");
    const hasUsage = omarchy() && Boolean(provider(row.program));
    const activeMeter = this.metrics.active[row.terminal];
    const meter = hasUsage ? (activeMeter?.provider === provider(row.program) ? activeMeter : null)
      ?? this.metrics.codex[row.chat?.id] : null;
    const meterText = meter?.used != null
      ? `${tokens(meter.used)} usati · ${meter.left == null ? "—" : (`${meter.estimated ? "≈" : ""}${tokens(meter.left)}`)} liberi`
      : meter?.last != null ? `${tokens(meter.last)} ultimo turno · — liberi` : "Token e contesto in attesa di dati";
    const quota = [
      ["Quota breve", meter?.short],
      ["Quota lunga", meter?.long],
    ].flatMap(([label, quota]) => quota?.[1] * 1000 > Date.now() ? [`${label} del piano ${quota[0]}% residuo`] : []);
    const description = [row.name, row.space?.name, kind, STATUS[row.status],
      hasUsage ? "Token della chat e spazio libero nel contesto" : null, ...quota].filter(Boolean).join(" · ");
    const pinLabel = row.pinned ? "Rimuovi dalle fissate" : "Fissa nella sidebar";
    const body = activate(h_flex().id(`open-${row.key}`).flex_1().min_w(0).h_full()
      .pl(8).gap(9).items_center().cursor_pointer().tooltip(description)
      .child(div().size(22).flex_none().rounded(corner(5)).flex().items_center().justify_center()
        .when(!nested, el => el.bg(t.raised))
        .child(programIcon(row.program, row.program?.key === "claude" ? t.ansi3 : row.chat || row.program?.agent ? t.accent : t.muted)))
      .child(v_flex().min_w(0).flex_1().gap(1)
        .child(div().truncate().when(row.active, el => el.font_semibold()).child(row.name))
        .when(hasUsage, el => el.child(div().truncate().text_size(10.5)
          .text_color(meter?.left == null ? t.dim : t.muted).child(meterText)))),
    () => this.open(row));

    return h_flex().id(`row-${row.key}`).h(hasUsage ? 39 : 28).flex_none().min_w(0).items_center()
      .rounded(corner(5)).pr(4).text_size(12.5).text_color(t.foreground)
      .bg(row.active ? t.selected : t.chrome).hover(style => style.bg(row.active ? t.selected : t.hover))
      .when(nested, el => el.ml(15))
      .on_hover((inside, cx) => {
        if (inside) this.hovered = row.key;
        else if (this.hovered === row.key) this.hovered = null;
        cx.notify();
      })
      .when(Boolean(row.tab), el => el.on_mouse_down("right", (_event, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu", kind: "popup", width: 200,
          props: { tab: "tab", target: { id: row.tab, space: row.space?.id } } });
      }))
      .child(body)
      .child(div().w(19).flex_none().flex().justify_center().child(this.status(t, row.status)))
      .child(activate(h_flex().id(`pin-${row.key}`).size(21).flex_none().items_center().justify_center()
        .rounded(corner(4)).cursor_pointer().tooltip(pinLabel).text_color(t.muted)
        .hover(style => style.bg(t.raised).text_color(t.accent))
        .child(glyph(row.pinned ? "pin-off" : "pin", 12).opacity(row.pinned || this.hovered === row.key ? 1 : 0.42)),
      (_event, cx) => this.togglePin(row, cx)));
  }

  project(t, project, rows, reveal) {
    const open = reveal || this.expanded.has(project.key);
    const active = project.live?.active || rows.some(row => row.active);
    const working = rows.some(row => row.status === "working");
    const body = activate(h_flex().id(`folder-${project.key}`).h(30).flex_none()
      .px(7).gap(8).items_center().rounded(corner(5))
      .bg(active ? t.raised : t.chrome).hover(style => style.bg(t.hover))
      .text_color(active ? t.accent : t.muted).cursor_pointer()
      .tooltip([project.name, project.live?.machine ?? project.folder].filter(Boolean).join(" · "))
      .child(glyph(open ? "chevron-down" : "chevron-right", 11))
      .child(glyph("folder", 15))
      .child(div().min_w(0).flex_1().truncate().text_size(12.5).font_medium().text_color(t.foreground).child(project.name))
      .when(working && !open, el => el.child(this.status(t, "working")))
      .child(div().min_w(17).text_right().text_size(11).text_color(t.muted).child(String(rows.length))),
    (_event, cx) => {
      toggleSaved(this.expanded, "expanded-projects", project.key);
      if (omarchy() && this.expanded.has(project.key)) this.refreshMetrics(cx);
      cx.notify();
    });
    const empty = project.folder
      ? activate(h_flex().id(`new-${project.key}`).h(27).ml(31).gap(6).items_center().cursor_pointer()
        .text_size(12).text_color(t.accent).child(glyph("plus", 12)).child("Apri progetto"), () => {
          if (project.live) run("space.select", { id: project.live.id });
          else run("space.new", { name: project.name, folder: project.folder, machine: "" });
        })
      : div().ml(31).py(4).text_size(12).text_color(t.muted).child("Cartella non disponibile");
    return v_flex().min_w(0).flex_none().child(body)
      .when(open, el => el.child(v_flex().min_w(0).pb(4)
        .children(rows.map(row => this.row(t, row, true)))
        .when(!rows.length, child => child.child(empty))));
  }

  heading(t, name) {
    return div().px(7).pt(12).pb(6).text_size(11).font_semibold().text_color(t.muted).child(name);
  }

  header(t, width) {
    const desktop = window();
    const trafficLights = desktop?.platform === "macos" && !desktop.fullscreen;
    return h_flex().size_full().bg(t.chrome).pl(trafficLights ? 76 : 14).pr(12)
      .items_center().gap(8).text_size(13.5).text_color(t.foreground)
      .when(width >= 160, el => el
        .child(image("frame/welcome/herdr.png").size(20).rounded(5))
        .child(div().flex_1().font_semibold().child("Herdr"))
        .child(this.button(t, "collapse-sidebar", "Comprimi la sidebar", "panel-left", () => {
          setShared("sidebar.width", width);
          run("layout.resize", { id: "sidebar", px: 76 });
        }).on_mouse_down("left", (_event, cx) => cx.stop_propagation())));
  }

  render() {
    const t = theme();
    const area = omarchy() ? layout()?.children?.find(node => node.id === "desk") : layout();
    const width = area?.children?.find(node => node.id === "sidebar")?.size?.px ?? 322;
    if (props()?.header) return this.header(t, width);
    if (width < 160) {
      return v_flex().size_full().items_center().pt(6)
        .child(this.button(t, "expand-sidebar", "Espandi la sidebar", "panel-left",
          () => run("layout.resize", { id: "sidebar", px: Math.max(230, shared("sidebar.width") ?? 322) })));
    }

    const { pinned, projects, loose, all } = this.model();
    const query = normalize(this.input.value());
    const matches = row => (!this.running || row.status === "working")
      && (!query || normalize(`${row.name} ${row.program?.name ?? ""}`).includes(query));
    const visiblePins = pinned.filter(matches);
    const working = omarchy() ? all.filter(row => row.status === "working" && !row.pinned && matches(row)) : [];
    const workingKeys = new Set(working.map(row => row.key));
    const looseMatches = query ? loose.filter(row => !row.pinned && !workingKeys.has(row.key) && matches(row)) : [];
    const visibleProjects = projects.flatMap(project => {
      const matchingName = Boolean(query) && normalize(project.name).includes(query);
      const rows = project.rows.filter(row => !row.pinned && !workingKeys.has(row.key)
        && (matches(row) || (matchingName && !this.running)));
      const hidden = this.running ? !rows.length : query && !matchingName && !rows.length;
      return hidden ? [] : [{ project, rows }];
    });
    const count = all.filter(row => row.status === "working").length;
    const filter = (id, label, on, action) => activate(h_flex().id(id).flex_1().min_w(0).h(27).gap(6)
      .justify_center().items_center().rounded(corner(5)).cursor_pointer().text_size(11.5)
      .font_semibold().bg(on ? t.selected : t.chrome).text_color(on ? t.accent : t.muted)
      .hover(style => style.bg(on ? t.selected : t.hover)).child(label), action);

    const utility = this.button(t, "workspace-search", "Cerca chat e progetti", "search", (_event, cx) => {
      this.searching = !this.searching;
      if (this.searching) cx.timer.after(10, () => this.input.focus());
      else this.input.set_value("");
      cx.notify();
    });
    const empty = this.running && count === 0 ? "Nessuna sessione in esecuzione" : "Nessun risultato";
    return v_flex().id("workspace-sidebar").size_full().min_h(0).bg(t.chrome)
      .child(v_flex().flex_none().px(12).pt(3).pb(9).gap(8).border_b(1).border_color(t.border)
        .child(h_flex().items_center().gap(5)
          .child(activate(h_flex().id("workspace-new").flex_1().min_w(0).h(31).px(8).gap(7).items_center()
            .rounded(corner(5)).cursor_pointer().bg(t.raised).hover(style => style.bg(t.hover))
            .text_color(t.foreground).text_size(12.5).font_semibold()
            .child(glyph("plus").text_color(t.accent)).child("Nuova sessione"),
          () => openOverlay({ mod: "new-menu", kind: "popup", width: 260, height: 490 })))
          .child(utility))
        .when(Boolean(this.searching), el => el.child(h_flex().h(32).px(8).gap(7).items_center()
          .rounded(corner(5)).border(1).border_color(t.input).bg(t.background)
          .child(glyph("search", 13).text_color(t.muted))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground))))
        .child(h_flex().gap(5)
          .child(filter("workspace-all", "Tutte", !this.running, (_event, cx) => this.setRunning(false, cx)))
          .child(filter("workspace-running", `In esecuzione${count ? ` · ${count}` : ""}`, this.running,
            (_event, cx) => this.setRunning(!this.running, cx)))))
      .child(v_flex().id("workspace-scroll").flex_1().min_h(0).px(12).pb(9).overflow_y_scrollbar()
        .when(!this.running || visiblePins.length > 0, el => el.child(this.heading(t, "Fissate"))
          .children(visiblePins.map(row => this.row(t, row)))
          .when(!query && !visiblePins.length && !this.catalogError, child => child.child(
            div().px(7).py(4).text_size(12).text_color(t.muted)
              .child(this.loading ? "Caricamento chat fissate…" : "Fissa una sessione con la puntina."))))
        .when(this.catalogError && !this.running, el => el.child(div().px(7).py(6).text_size(12).text_color(t.blocked)
          .child("Chat Codex non disponibili. Riprova dalla palette.")))
        .when(working.length > 0, el => el.child(this.heading(t, "In esecuzione"))
          .children(working.map(row => this.row(t, row))))
        .when(looseMatches.length > 0, el => el.child(this.heading(t, "Altre sessioni"))
          .children(looseMatches.map(row => this.row(t, row))))
        .when(visibleProjects.length > 0, el => el.child(this.heading(t, "Progetti"))
          .children(visibleProjects.map(({ project, rows }) => this.project(t, project, rows, this.running || Boolean(query)))))
        .when(!visiblePins.length && !visibleProjects.length && !looseMatches.length && !working.length && (this.running || query), el => el.child(
          div().px(7).py(15).text_size(12).text_color(t.muted).child(empty))));
  }
}
