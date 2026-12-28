"""A desktop's notification server and tray area, on a private session bus (driver/notifications.ts).

Prints one JSON line per call it receives, and does what each line of its stdin says: `click <id>`
activates a notification as a person would, which also closes it. Needs only GLib's Python bindings.
"""
import json
import sys

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

NOTIFICATIONS = """<node><interface name="org.freedesktop.Notifications">
  <method name="GetCapabilities"><arg direction="out" type="as"/></method>
  <method name="GetServerInformation"><arg direction="out" type="s"/><arg direction="out" type="s"/><arg direction="out" type="s"/><arg direction="out" type="s"/></method>
  <method name="Notify"><arg direction="in" type="s"/><arg direction="in" type="u"/><arg direction="in" type="s"/><arg direction="in" type="s"/>
    <arg direction="in" type="s"/><arg direction="in" type="as"/><arg direction="in" type="a{sv}"/><arg direction="in" type="i"/><arg direction="out" type="u"/></method>
  <method name="CloseNotification"><arg direction="in" type="u"/></method>
  <signal name="NotificationClosed"><arg type="u"/><arg type="u"/></signal>
  <signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
</interface></node>"""
WATCHER = """<node><interface name="org.kde.StatusNotifierWatcher">
  <method name="RegisterStatusNotifierItem"><arg direction="in" type="s"/></method>
  <method name="RegisterStatusNotifierHost"><arg direction="in" type="s"/></method>
  <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
  <property name="ProtocolVersion" type="i" access="read"/>
</interface></node>"""
PATH = "/org/freedesktop/Notifications"

bus = Gio.bus_get_sync(Gio.BusType.SESSION)
loop = GLib.MainLoop()
for taken in ("org.freedesktop.Notifications", "org.kde.StatusNotifierWatcher"):
    has_owner = bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner",
                              GLib.Variant("(s)", (taken,)), None, Gio.DBusCallFlags.NONE, -1, None).unpack()[0]
    if has_owner:
        sys.exit("a real desktop answers on this session bus: run under dbus-run-session")
open_ids, items, last = set(), [], 0


def say(**event):
    print(json.dumps(event), flush=True)


def closed(number, reason):
    open_ids.discard(number)
    bus.emit_signal(None, PATH, "org.freedesktop.Notifications", "NotificationClosed", GLib.Variant("(uu)", (number, reason)))


def notifications(_bus, _sender, _path, _interface, method, parameters, invocation):
    global last
    values = parameters.unpack()
    if method == "GetCapabilities":
        # As GNOME Shell: a body here is markup, and a click is the default action.
        invocation.return_value(GLib.Variant("(as)", (["actions", "body", "body-markup", "persistence", "sound"],)))
    elif method == "GetServerInformation":
        invocation.return_value(GLib.Variant("(ssss)", ("fake", "fyso", "1", "1.2")))
    elif method == "Notify":
        _app, replaces, _icon, title, body, actions, hints, _timeout = values
        last = replaces or last + 1
        open_ids.add(last)
        invocation.return_value(GLib.Variant("(u)", (last,)))
        say(kind="shown", id=last, title=title, body=body, actions=actions, silent=bool(hints.get("suppress-sound")) or hints.get("urgency") == 0)
    elif method == "CloseNotification":
        invocation.return_value(None)
        if values[0] in open_ids:
            closed(values[0], 3)
            say(kind="closed", id=values[0])


def watcher(_bus, sender, _path, _interface, method, parameters, invocation):
    if method == "RegisterStatusNotifierItem":
        name = parameters.unpack()[0]
        items.append(f"{sender}@{name if name.startswith('/') else '/StatusNotifierItem'}")
    invocation.return_value(None)


def watched(_bus, _sender, _path, _interface, name):
    if name == "RegisteredStatusNotifierItems":
        return GLib.Variant("as", items)
    return GLib.Variant("b", True) if name == "IsStatusNotifierHostRegistered" else GLib.Variant("i", 0)


def command(_source, _condition):
    line = sys.stdin.readline()
    if not line:
        loop.quit()
        return False
    number = int(line.split()[1])
    bus.emit_signal(None, PATH, "org.freedesktop.Notifications", "ActionInvoked", GLib.Variant("(us)", (number, "default")))
    closed(number, 2)
    return True


bus.register_object(PATH, Gio.DBusNodeInfo.new_for_xml(NOTIFICATIONS).interfaces[0], notifications, None, None)
bus.register_object("/StatusNotifierWatcher", Gio.DBusNodeInfo.new_for_xml(WATCHER).interfaces[0], watcher, watched, None)
bus.signal_subscribe(None, "com.canonical.Unity.LauncherEntry", "Update", None, None, Gio.DBusSignalFlags.NONE,
                     lambda *a: say(kind="badge", properties={k: v for k, v in a[5].unpack()[1].items() if k in ("count", "count-visible")}))
for name in ("org.freedesktop.Notifications", "org.kde.StatusNotifierWatcher"):
    Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, None, None)
GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, command)
GLib.idle_add(lambda: say(kind="ready"))
loop.run()
