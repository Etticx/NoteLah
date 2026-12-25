<div align="center">

<img src="docs/images/logo.svg" width="96" alt="NoteLah logo">

# NoteLah

**Jot it down lah, before you forget.**

Tasks, notes and a private AI helper in one Windows app. No account, no cloud.

[Install](#install) · [Privacy](PRIVACY.md) · [How the AI works](docs/RAG.md)

<img src="docs/images/today.png" width="820" alt="Today page with the week, a to-do list and finished tasks">

</div>

## Ask what to do first

Chat reads your tasks and notes, suggests where to start, and links its answers to the note they came from. Nothing is added until you say yes.

<img src="docs/images/chat.png" width="820" alt="Chat answering a question from a note, then suggesting an order for today's tasks">

## See your effort add up

Finish tasks and watch your year turn green, then greener.

<img src="docs/images/profile.png" width="820" alt="Profile page with a green activity grid">

## Keep notes close

Write notes or import PDF, Markdown and text files, then sort them into folders.

<img src="docs/images/notes.png" width="820" alt="Notes page with folders and note cards">

## Also inside

- **Quick add:** press `Ctrl+Shift+Space` anywhere in Windows
- **Reminders and repeating tasks**
- **Calendar**, plus a **Later** list for undated ideas
- **Backups**, and optional encryption

## Install

You need Windows, [Git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org) 22.12 or newer.

**1. Build the app.** In Command Prompt:

```bat
git clone https://github.com/Etticx/NoteLah.git
cd NoteLah
npm ci
npm run package:win
```

**2. Open it.** Run `release\NoteLah-0.1.0.exe`. You can move this file anywhere. It is unsigned, so Windows may show a warning.

**3. Turn on Chat (optional).** Install [Ollama](https://ollama.com/download), then download the two free models (about 2.2 GB):

```bat
ollama pull qwen3.5:2b-q4_K_M
ollama pull nomic-embed-text
```

Everything except Chat and task suggestions works without this step.

> The AI is a small model running on your laptop. It can miss details or get things wrong, so check the linked note.

## Develop

`npm run dev` starts the browser version, `npm run desktop` opens the Windows app, and `npm test` runs the tests. See [contributing](CONTRIBUTING.md), the [AI planner](docs/AGENT.md) and [notes storage](docs/NOTES_STORAGE.md).

## About

I kept forgetting what I had to do, so I built NoteLah. It is also how I'm learning retrieval-augmented generation (RAG).

[MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [AI limits](DISCLAIMER.md)
