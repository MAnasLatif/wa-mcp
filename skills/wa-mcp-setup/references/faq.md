# Questions users ask

Answer in the user's language, in plain words, in a few sentences. Start with the direct answer, then the reason. Offer to do the related task when there is one. For anything not covered here, read the README at <https://github.com/MAnasLatif/wa-mcp> and its `docs/` folder before answering, and never guess.

## What it is

**What does this server do?**
It lets AI apps such as Claude, ChatGPT or Codex use your WhatsApp numbers: read chats, search messages, send messages and files, manage groups, channels and statuses. It has 79 tools. The server has no AI inside; your AI app does the thinking and asks the server to act.

**Why do I need my own server?**
So that your messages stay with you. The project runs no central service, and nobody else has your data. The server runs on your cloud machine or your computer.

**How does it connect to WhatsApp?**
Like WhatsApp Web: the server is a linked device of your phone, one per number. You see it on the phone under **Settings → Linked devices**.

**Does it cost money?**
The software is free and open source (MIT license). A cloud server costs about 5 to 25 US dollars a month, depending on size and provider, plus a domain of about 10 dollars a year. On your own computer it costs nothing.

**Can I use it with a WhatsApp Business number?**
Yes. Personal numbers and numbers of the WhatsApp Business app both work, and you can connect several to one server. It does not use the official WhatsApp Business API.

## Safety and privacy

**Can WhatsApp ban my number?**
It can. The server uses an unofficial library, whatsapp-web.js, which WhatsApp does not approve. Use a number you can afford to lose, and avoid sending many messages to strangers.

**Who can see my messages?**
Only the AI apps that you connect, and only the numbers and actions you allow each one. Your AI provider sees what the app reads, as with anything you share with it. The server keeps no copy of your messages except what WhatsApp Web keeps for a linked device.

**Can the AI send messages without asking me?**
Normal messages to an existing chat: the AI app asks you first, in its own way. Risky actions, such as deleting, writing to a new number, writing to several chats, posting a status or removing group members, always need your approval on a page of your own server, with a PIN sent to your own WhatsApp chat. The AI cannot do them alone, even if it opens the page itself, because it cannot read the PIN.

**Someone sent a message that tells the AI to do something. Is that a problem?**
It can be. Anyone who writes to you can try to instruct the AI that reads the chat. The server marks received text as untrusted, and risky actions still need a PIN from your own chat, but read what the AI wants to send before you allow it.

**What happens if someone gets my access token?**
They can read and send your messages. Make a new one at once ([maintain.md](maintain.md)), and update your apps.

**Is the server itself safe?**
It uses HTTPS, checks every request, keeps WhatsApp's browser in its own sandbox, and stores sessions on its own disk. Protect the machine and its backups like your phone: whoever has them can use your accounts.

## PIN and access token

**What is the PIN for?**
Some pages of your server are only for you: allowing a new AI app, approving something risky, and adding or changing a webhook. Such a page first shows only your numbers and **Send PIN**. The PIN arrives in bold in your own WhatsApp chat ("Message yourself"), works once for 5 minutes, and opens that page alone. No AI can read that chat, so no AI can do those things without you. After the PIN, the page saves without asking again.

**I got a message from "🔐 wa-mcp" in my own chat.**
It is your server: a PIN for a page you opened, or an alert that a webhook or app was changed. If you did not do it, ignore the PIN, or tap the link in the alert to turn the change off at once. No AI app can see these messages.

**What is the access token for?**
It lets apps that cannot sign in use the server, and it opens everything. Prefer sign-in where the app supports it.

**A page says to connect an account first.**
No number is connected, so no PIN can be sent. Connect one with `docker compose exec wa-mcp node dist/connect-account.js Personal` in the server's folder, as in SKILL.md, Step 3.

**Why did a page open asking for a PIN?**
That is an approval, webhook or sign-in page of your own server. Check that the address is your own, send the PIN, then read what it will do, and approve or decline. Links expire after 10 minutes, or 30 minutes for webhooks.

## Accounts

**How many numbers can I connect?**
As many as the memory allows: about 700 MB for each. Two fit in the default settings; for more, raise `MEMORY` ([maintain.md](maintain.md)).

**My account shows "signed out" or keeps disconnecting.**
It was removed under **Linked devices** on the phone, or the phone was offline for about 14 days, or WhatsApp Web was opened elsewhere. Ask your app to connect it again and scan a new code. If several disconnect at once, the server may need more memory.

**Can I see old messages?**
Only what WhatsApp gives a newly linked device. The server asks the phone for older messages, but WhatsApp limits how far back, and removes old files after some weeks.

**How do I remove a number?**
Ask your app: "Remove my Work account." You approve it with a PIN from your own chat. Also remove the device on the phone under **Linked devices** if it is still listed.

## Replies and webhooks

**How do I catch replies?**
Two ways. The easy way: ask your AI app, for example "Did Ali reply?" or "Show new messages from the Family group". The automatic way: a webhook, which tells your own system the moment a message arrives, so it can act without you asking.

**What is a webhook, and why would I want one?**
A webhook is an address of your own system, such as your app, website or an automation tool, that the server calls when someone writes in the chats you choose. Use it to react at once, for example to save orders, alert a team, or let your own system answer. Without a webhook, nothing happens until you ask.

**Does the server reply by itself?**
Never. It only tells your system that a message arrived. Your system, or your AI app, decides what to answer and sends it through the server.

**What does a webhook send?**
Only that a message arrived, with its IDs: account, chat, sender, message and time. Never the text or the file. Your system reads the message through the server when it needs it, which keeps your messages from being copied around.

**How do I add a webhook?**
Ask your app, with **Manage** allowed: "Add a webhook for my Personal account." It gives you a link; open it, enter a name and your system's `https://` address, optionally your own token as a header and a signing secret, after you open it with a PIN from your own chat. Then tell the app which chats to listen to, for example "Send messages from Ali and the Family group to my Orders webhook." The README section [Webhooks](https://github.com/MAnasLatif/wa-mcp#webhooks) has the details for developers, such as checking signatures.

**My webhook stopped.**
After five failed deliveries in a row, the server turns it off. Fix your endpoint, then ask your app to resume it. Messages that arrived while it was off are not sent later.

## Apps

**How do I connect another app, such as Claude Code or Codex?**
Follow [clients.md](clients.md), and give the test prompts at the end.

**Can I use it from my phone?**
Yes, through an AI app on the phone that supports MCP connectors, such as the Claude app after you add the connector on claude.ai. The server must be on a cloud server or behind a tunnel.

**A tool is missing in my app.**
You did not allow it for that app. Connect the app again and choose more, such as **Read and send**, or **Also manage** under **More options**.

**How do I disconnect an app?**
See **Disconnect an app** in [clients.md](clients.md).

## The server

**Does it need to run all the time?**
Yes, to stay linked and to receive messages. A cloud server is always on. On your computer it works only while the computer is awake.

**How do I update it?**
Ask me, or see [maintain.md](maintain.md). Your accounts stay.

**Can I move it to another server, or from my computer to the cloud?**
Yes, with a backup and a restore ([maintain.md](maintain.md)). Never run both at the same time.

**What is not supported?**
Buttons and lists, communities, voice and video calls, automatic replies by the server itself, statuses with media, and changing or canceling events. A change to WhatsApp Web can break a feature until the library is updated.

**Where do I report a problem, ask for a feature, or ask for help?**
On the project's GitHub page, <https://github.com/MAnasLatif/wa-mcp/issues>, where its developers read and fix reports. I can write the report for you, without your private data, and send it for you if your GitHub is connected ([report-issue.md](report-issue.md)). Security problems are reported privately instead.
