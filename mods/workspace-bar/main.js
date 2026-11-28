import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { focused, layout, props, run, setShared, shared, spaces, theme, window } from "herdr";

const asset = name => `mods/workspace-chrome/${name}.svg`;

function panel(id) {
  const desk = layout()?.children?.find(node => node.id === "desk");
  return id === "sidebar"
    ? desk?.children?.find(node => node.id === id)
    : desk?.children?.find(node => node.id === "work")
      ?.children?.find(node => node.id === "work-body")
      ?.children?.find(node => node.id === "panel");
}

function button(t, id, icon, label, action, text) {
  const activate = (_event, cx) => { cx.stop_propagation(); action(); };
  return h_flex().id(id).h(27).px(7).gap(5).flex_none().items_center().tab_index(0)
    .text_size(11.5).text_color(t.muted).tooltip(label).cursor_pointer()
    .hover(style => style.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .on_click(activate)
    .on_key_down((event, cx) => { if (["enter", "space"].includes(event.key)) activate(event, cx); })
    .child(svg(asset(icon)).size(14).flex_none())
    .when(Boolean(text), el => el.child(text));
}

function toggleSidebar() {
  const width = panel("sidebar")?.size?.px ?? 346;
  if (width >= 160) setShared("sidebar.width", width);
  run("layout.show", { id: "sidebar" });
  run("layout.resize", { id: "sidebar", px: width < 160 ? Math.max(230, shared("sidebar.width") ?? 346) : 62 });
}

function togglePanel(which) {
  const p = panel("panel");
  if (!p?.hidden && p?.children?.[0]?.active === which) {
    run("layout.hide", { id: "panel" });
    return;
  }
  run("layout.show", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: which });
}

export default class WorkspaceBar extends View {
  render() {
    const t = theme();
    if (props()?.part === "tools") {
      return h_flex().size_full().justify_end().items_center().px(6).gap(2)
        .child(button(t, "workspace-tokens", "layers", "Token usage · Ctrl+Shift+U",
          () => run("mod.open", { name: "token-usage" }), "Token"))
        .child(button(t, "workspace-git", "git-branch", "Lazygit · Ctrl+Shift+G",
          () => run("mod.open", { name: "lazygit" })))
        .child(button(t, "workspace-questions", "file-text", "Domande agenti · Ctrl+Shift+Q",
          () => run("mod.open", { name: "agent-questions" })))
        .child(button(t, "workspace-settings", "settings", "Impostazioni",
          () => run("app.settings")));
    }
    const mac = window()?.platform === "macos" && !window()?.fullscreen;
    const active = spaces().find(space => space.id === focused()?.space);
    return h_flex().size_full().min_w(0).items_center().gap(5).pl(mac ? 82 : 10).pr(6)
      .child(button(t, "workspace-sidebar-toggle", "sidebar", "Comprimi o espandi la sidebar", toggleSidebar))
      .child(button(t, "workspace-files-toggle", "files", "File del progetto", () => togglePanel("files")))
      .child(button(t, "workspace-changes-toggle", "git-compare", "Modifiche Git", () => togglePanel("changes")))
      .child(div().w(1).h(15).mx(4).flex_none().bg(t.border))
      .child(image("frame/welcome/herdr.png").size(15).flex_none())
      .child(div().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground)
        .child(active?.name || "Omarchy Workspace"));
  }
}
