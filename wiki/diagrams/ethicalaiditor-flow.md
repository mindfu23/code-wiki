---
title: "EthicalAIditor — Data Flow"
tags: ["architecture", "ai", "document-editing"]
language: "typescript"
updated: "2026-12-02"
description: "Architecture flow for EthicalAIditor: a writing editor that uses only models trained on openly licensed text."
source_repo: "EthicalAIditor"
taxonomy:
  type: diagram
  visibility: public
  domain: [content-tools, ai-tooling]
---

# EthicalAIditor Data Flow

Writing editor with .docx import/export that uses only models trained on openly licensed text.

```mermaid
flowchart LR
    User([User]) --> React["React SPA<br/>Netlify"]
    User -->|upload .docx| React
    React -->|session token| W["Cloudflare Worker<br/>auth, limits, RAG"]
    W -->|chat| LLM["Own model server<br/>Cloud Run, Pleias 350M"]
    W -->|embeddings| AI["Workers AI"]
    W <-->|search| V["Vectorize"]
    W <-->|sessions, usage, jobs| DB["D1"]
    React -.->|desktop and mobile| Local["On-device model<br/>llama.cpp"]
    W --> React
    React -->|export .docx| User
```

## Key Services
- **Cloudflare Worker**: session tokens, usage limits, retrieval (RAG), audit jobs. All AI calls go through it
- **Own model server** (Flask on Cloud Run): runs Pleias 350M
- **Workers AI + Vectorize**: embeddings and semantic search over manuscript chunks
- **D1**: sessions, usage, style assets, audit jobs
- **On-device models**: llama.cpp in the Electron and Capacitor apps
- **Document processing**: .docx import/export in the browser
