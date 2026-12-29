---
name: payment-subscriptions
description: Guides wiring the generic payment-subscriptions fallback, configuring bounded charge recovery, and diagnosing stalled renewals or reconciliation holds. Use when a payment provider lacks native subscriptions or the merchant explicitly chooses a locally owned renewal clock.
metadata:
  category: antelopejs-module
---

# payment-subscriptions

Implements the subscriptions interface for any payment provider. Consumers code
against `@antelopejs/interface-subscriptions` (see its skill); this module is
what you wire.

Prefer Stripe's native subscriptions for Stripe users. Use this module only as
an explicit fallback, disabling Stripe's subscriptions export or configuring
consumer import overrides so just one implementation owns each subscription.

## Wiring

Run `ajs project modules add @antelopejs/payment-subscriptions` in a project.
For an embedded runtime, add the module to the host runtime configuration instead.

```ts
modules: {
  subscriptions: { source: { type: "package", package: "@antelopejs/payment-subscriptions" }, config: {} },
  payments: { ... },   // anything implementing @antelopejs/interface-payment
  mongodb: { ... },    // anything implementing @antelopejs/interface-database with atomicMutation
  redis: { ... },      // optional
}
```

## Config (all optional)

| Field                | Default             | Meaning                                                                           |
| -------------------- | ------------------- | --------------------------------------------------------------------------------- |
| `pollIntervalMs`     | 60 000              | Database poll without Redis: max lateness of a renewal                            |
| `sweepIntervalMs`    | 900 000             | Database sweep with Redis: catches tasks Redis lost                               |
| `leaseMs`            | 300 000             | How long one instance's claim on a renewal lasts                                  |
| `retryDelaysMs`      | 1d, 3d, 7d          | Retries after a failed renewal, then it ends                                      |
| `settlementPollMs`   | 3 600 000           | How often a still-settling charge is read again                                   |
| `errorBackoffMs`     | 300 000             | Retry delay when the payment provider is unreachable                              |
| `batchSize`          | 100                 | Due subscriptions handled per sweep                                               |
| `providerSchedule`   | `payment-interface` | Mirror the schedule with the provider (seam; one schedule)                        |
| `guaranteedReplayMs` | `0`                 | Verified provider replay retention with a safety margin; default allows no replay |

## Facts to reason from when debugging

- **The database is the truth.** Schema `payment-subscriptions`, table
  `subscriptions`; `dueAt` is what the sweep queries, `nextActionAt` is the next
  renewal, retry or settlement read, `outbox` holds undelivered events,
  `leaseOwner`/`leaseUntil` is the current claim.
- **Charged at most once per attempt.** A claim (conditional write) precedes every
  charge; the charge's idempotency key is
  `payment-subscriptions:<id>:<period>:<attempt>`. Two payments for one period
  with different attempts are deliberate retries, not duplicates.
- **A handler that keeps failing** is logged once per event and instance. The
  event is delivered again after `errorBackoffMs`, then ever later, up to one
  hour; a renewal that falls due waits `errorBackoffMs` at most.
- **Late renewal without Redis** is expected up to `pollIntervalMs`.
- **Renewals due together, with Redis**, are taken by one instance. When it stops
  it puts back the tasks it has not run, and another instance takes them about a
  second later. A killed instance puts nothing back: they wait for the sweep.
- **The log line `renewal clock is polling|redis`** at start says which trigger
  is in use. A handler-registration failure logs a warning and falls back to
  polling.
- **The clock runs once every required module has started**, so an event left
  from a crash reaches the handlers they register in `construct()` or `start()`.
  An optional module starts later and can miss it.
- **On shutdown** the module finishes and records the renewals in progress and
  starts no others; the rest wait for the next start or another instance. The
  core exits after 10 seconds, so a charge longer than that is still cut off.
- **An uncertain charge** retries with the pinned method and same key only
  strictly before persisted `attemptReplayUntil`. Verify retention for every
  account before setting `guaranteedReplayMs`; never assume Stripe's duration.
- **A reconciliation hold** appears in `vendorData.reconciliationRequired` and
  logs. Unknown expired or legacy attempts halt; known pending IDs are read only.
  Method updates and cancellation do not restart held charges. Before repairing
  state, follow [operational recovery](../../docs/3.failed-renewals.md#reconciliation-and-operational-recovery).
- **Payment charges carry `metadata.antelopeSubscription`.**
- **Metadata keys** must be non-empty, contain no `.` and not start with `$`:
  the database interface refuses such field names. `CreateSubscription` rejects
  them by name with `InvalidSubscriptionRequestError`, before any charge.

## Not in this module

Proration, dunning beyond the retry list, tax, coupons, metered billing, several
items per subscription. A Mangopay provider schedule is a seam
(`ProviderSchedule`), not an implementation.
