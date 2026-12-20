# AI-Powered Ticket Management System

## Problem

We receive hundreds of support emails daily. Our agents manually read, classify, and respond to each ticket — which is slow and leads to impersonal, canned responses.

## Solution

Build a ticket management system that uses AI to automatically classify, respond to, and route support tickets — delivering faster, more personalized responses to students while freeing up agents for complex issues.

## Features

- Receive support emails and create tickets
- Auto-generate human-friendly responses using a knowledge base
- Ticket list with filtering and sorting
- Ticket detail view
- AI-powered ticket classification
- AI summaries
- AI-suggested replies
- User management (admin only)
- Dashboard to view and manage all tickets

## Ticket Statuses

- Open
- Resolved
- Closed

## Ticket Categories

- General Question
- Technical Question
- Refund Request

## User Roles

- **Admin**: Deployed with the system. Can create and manage agents.
- **Agent**: Created by admin. Can view and manage tickets.

## Decisions made while building it (Assignment 2)

The sections above are the original scope and are unchanged. These are the decisions and limits of the version actually built:

- **Local, demo mode.** Everything runs locally. Email and AI run in mock mode, marked in the UI ("AI · דמה"). Data, permissions, drafts and the send queue are real. A real mail provider, a real AI model and public hosting are optional extensions and are not done.
- **Customers have no accounts.** They write by email only. Every admin and agent sees and handles every ticket.
- **Who can do what:**
  - tickets: admins and agents;
  - users page: admins only;
  - failed or unknown sends (the outbox page): admins only;
  - public sign-up: off for everyone.
  The server enforces all of this; the UI only hides what the role can't use.
- **Statuses:** Open → Resolved, Resolved → Open, Resolved → Closed. **Closed is final.** A customer reply to a closed ticket opens a new Open ticket linked to the old one (`parentTicketId`). Saving with an outdated version is refused with 409. Tickets and their history are never deleted.
- **Classification is a suggestion.** The AI proposes one of the three categories with a reason, and an agent has to approve it. The change is recorded in the ticket history.
- **Replies are never sent by AI.** AI suggests or polishes text. An agent saves a draft, previews it (the recipient is always the ticket's requester) and approves it. A separate worker sends approved replies once, and an unclear result is never resent automatically.
- **Knowledge base:** suggested replies cite only knowledge-base articles (with key and version, for example KB-LOGIN-01) that were given to the AI. With no matching article, the suggestion asks the customer for clarification.
- **Not built:** assigning tickets to agents, changing roles or resetting passwords from the UI, an inbound email webhook, and deployment.
