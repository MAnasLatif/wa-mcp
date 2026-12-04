# Connect AI apps

Every app needs the server's address with `/mcp` at the end: `https://wa.example.com/mcp` on a cloud server, or `http://localhost:3000/mcp` on this computer. Use this file during setup, and whenever the user later asks "how do I connect Claude Code" or another app.

## Two ways to connect

Explain the choice in plain words, and recommend sign-in:

- **Sign-in (OAuth), recommended.** The user adds only the address. The app opens a page of their own server, where the user chooses which numbers the app may use and what it may do, and allows it with a PIN sent to their own WhatsApp chat, or the owner password when no number is connected. It needs `OWNER_PASSWORD`. Each app can be disconnected alone.
- **Access token.** For apps that cannot sign in, or when the owner password is not set. The app sends the header `Authorization: Bearer` followed by the token. It may use every tool for every number, so give it only to apps the user fully trusts.

On the sign-in page, tell the user to:

1. Check that the page is on their own address. With a connected number, pick it, press **Send PIN**, and type the 6 digits from their own chat ("Message yourself"); otherwise type the owner password.
2. Choose **reading**, or **reading and sending**. Choose **Manage** only for an app they fully trust; it is needed for adding numbers, webhooks and disconnecting apps.

When an app needs the access token, read it from `.env` only into that app's settings, for example with `grep '^MCP_ACCESS_TOKEN=' .env | cut -d= -f2-` inside the command that uses it, and never show it in the chat. When the user must paste it into an app's settings window themselves, tell them where it is and let them copy it on their own screen.

## Claude Code

You can do this yourself when you run on the user's computer. Add the server for every folder, then ask the user to run `/mcp` inside Claude Code, choose `whatsapp` and sign in:

```bash
claude mcp add --transport http --scope user whatsapp https://wa.example.com/mcp
```

With the access token instead, add `--header "Authorization: Bearer TOKEN"` at the end. Check with `claude mcp list`. Guide: <https://code.claude.com/docs/en/mcp>.

## Codex

Add this to `~/.codex/config.toml` (create it if missing), then run `codex mcp login whatsapp`, which opens the sign-in page:

```toml
[mcp_servers.whatsapp]
url = "https://wa.example.com/mcp"
```

With the access token instead, add `bearer_token_env_var = "WA_MCP_TOKEN"` to that section, and set the environment variable `WA_MCP_TOKEN` to the token before Codex starts. The Codex app and CLI share this file. Guide: <https://developers.openai.com/codex/mcp>.

## Claude Desktop and claude.ai

They reach the server from the internet, so it needs a public `https://` address: a cloud server, or a tunnel from [local.md](local.md). Guide the user:

1. Open **Customize**, then **Connectors**.
2. Choose **Add**, then **Add custom connector**.
3. Enter the name `WhatsApp` and the URL `https://wa.example.com/mcp`.
4. For sign-in: choose **Sign in now** and **Register automatically**, then allow it on the page of their server. For the access token: choose **No sign in**, and add the request header `authorization` with the value `Bearer ` followed by the token.

On a Team or Enterprise plan, an owner adds the connector under **Organization settings**. Guide: <https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp>.

## ChatGPT

ChatGPT accepts no access token, so it needs the owner password and a public `https://` address. Guide the user to add a custom MCP server, or connector, with the URL `https://wa.example.com/mcp` and OAuth. Where this setting is, and whether their plan may use tools that write, changes often: open <https://developers.openai.com/api/docs/guides/developer-mode> and give the user the current steps. ChatGPT was not yet tested with this server, so tell the user, and offer to report any problem to the project ([report-issue.md](report-issue.md)).

## Other apps

Any app that supports remote MCP servers over HTTP works, such as Cursor, VS Code, Windsurf or Gemini CLI. Read that app's current MCP guide, and give it the URL with OAuth, or the URL and the header `Authorization: Bearer TOKEN`. Apps that support only local, `stdio` servers cannot connect directly.

## Test prompts

After an app is connected, give the user these to try in that app, one at a time. Before a number is linked, only the first and the sign-in prompt work.

1. **Connection:** "List my WhatsApp accounts." The app answers with the accounts and their status, or says there are none yet.
2. **Link a number:** "Add a WhatsApp account named Personal and connect it." The app gives a link to the sign-in page (Step 4 of SKILL.md).
3. **Reading:** "Show my 5 most recent WhatsApp chats." The app lists the chats.
4. **Sending:** "Send 'Hello from my AI' to my own WhatsApp chat." The message appears in the user's own chat, **Message yourself**, on the phone. The app asks first, as it does for every message.

Give 2 or 3 of them, the connection prompt first. If one fails, use [troubleshooting.md](troubleshooting.md).

## Disconnect an app

Logging out in an app may not end its permission on the server; Codex, for example, keeps it. A permission ends when the user revokes it, or after 30 days without use.

1. In an app with **Manage**, ask: "List my connected clients."
2. Several entries with the same name are separate permissions; the one in use is usually the newest.
3. Ask: "Disconnect the other Codex entries." It ends them at once.

An app that uses the access token cannot be disconnected alone: change the token instead ([maintain.md](maintain.md)).
