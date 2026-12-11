<sub>[Dvarim docs](README.md) › Devices & sync</sub>

# Claude

Dvarim's server can be a connector for Claude. Once it's connected, you can ask Claude what's on Today, have it add a to-do to a project, move something to tomorrow, or tick things off, and it all lands in the same Markdown files as everything else. It works in Claude on the web, on the phone and on the desktop, and in Claude Code.

It's off until you connect it, and it needs a password set on the server, since that's what you sign in with.

## Connecting it

Your server has to be reachable from the internet over https, because Claude's own servers are the ones that call it. If you reach Dvarim only on your home network or over Tailscale, Claude can't get to it.

1. In Claude, open **Customize → Connectors** and choose **Add custom connector**.
2. Give it a name, like Dvarim, and the address of your server with `/mcp` on the end: `https://todo.example.com/mcp`. Leave the advanced settings empty.
3. Press **Connect**. A Dvarim page opens asking "Connect Claude to Dvarim?". Type your password (and your name, if other people have accounts on your server) and press **Allow**.

That's it. You're sent back to Claude, and the connector shows as connected. In Claude Code it's `claude mcp add --transport http dvarim https://todo.example.com/mcp`, and then `/mcp` to sign in the same way.

If you've invited other people onto your server, each of them connects with their own name and password and gets their own to-dos, nobody else's.

## What Claude can do

| Tool | What it does |
| --- | --- |
| list_tasks | the to-dos in a list (Inbox, Today, Tomorrow, Upcoming, Anytime, Someday, Deadlines, Repeating, Logbook), a project or an area |
| search_tasks | finds to-dos by their words, as Quick Find does |
| get_task | one to-do with its notes and checklist |
| list_projects | your areas, projects, headings and tags, with today's date |
| add_task | a new to-do, with a when, deadline, reminder, tags, notes and a checklist. It can also read the title as a Quick Add line, so "Call the plumber tomorrow #home" works |
| update_task | changes any of those |
| complete_task, reopen_task | ticks a to-do off, or brings it back |
| move_task | to the Inbox, into a project or area, or out on its own |

Dates can be words: "tomorrow", "fri", "in 3 days", "someday". There's no tool for deleting a to-do, on purpose. If you want one gone, Claude can complete it, or you can delete it in the app.

## Disconnecting

A connection shows in **Settings → Sync** with your devices, named Claude. **Remove** stops it at once, and Claude has to ask for your password again to come back. Removing the connector in Claude's own settings does the same from the other side.

## How it's kept safe

- Only the apps the server knows can ask to connect: Claude, by default. Any other app gets a page saying so. `DVARIM_CONNECTOR_CLIENTS` changes the list, if you ever need to.
- Nothing connects without your password, typed on your own server's page. Claude never sees it.
- What Claude gets is a key for to-dos and nothing else. It can't change your password, see your devices, invite people or read the folder over WebDAV.
- The key lasts an hour and Claude renews it as it goes. Each renewal retires the last one.

Behind a proxy or a tunnel, the server works out its own address from what the proxy tells it. If Claude says it can't sign in, set `DVARIM_PUBLIC_URL` to the address you use, like `https://todo.example.com`, and connect again. The technical details are in [the API](API.md#claude-and-other-mcp-apps-mcp).
