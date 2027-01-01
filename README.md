# @ottili/foundation-notifications

Ottili Foundation notification **state layer** (WS-J), reconciled from foundation-2.1's
`foundation-notifications` (the v1 notifications state layer ported as a standalone package).

Contains the pure inbox model, delivery preferences (type defaults, channel availability, quiet
hours, digests), the realtime transport (SSE → polling fallback → backoff, company-validated) and
the controller that binds them together with optimistic updates and rollback. The Platform-backed
adapter (`platformNotificationBackend`) bridges the UI-facing model to the canonical
`@ottili/foundation-capabilities/notifications` surface.

> **State layer only.** The v1 UI components (bell, inbox, preferences form) are not included:
> they import v1 primitive names the adopted v2 `foundation-ui` does not provide. Those arrive in
> a dedicated product/consumer workstream (see GAP_AUDIT). The canonical `foundation-capabilities
> /notifications` *surface* stays the authority; this package supplies the state layer on top of it.

Public subpaths: `.`, `./inbox`, `./preferences`, `./transport`, `./controller`, `./adapter`,
`./contracts`.

Runtime support (declared): `B / - / S / -`. Proven by the WS-J reconcile suite: `S`.
