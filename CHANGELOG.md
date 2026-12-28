# Changelog

## v0.2.0

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.1.1...v0.2.0)

### 🔥 Performance

- **engine:** Release the schedule without rereading the subscription ([#109](https://github.com/AntelopeJS/payment-subscriptions/pull/109))
- **engine:** Commit a charge from the record it pinned ([#110](https://github.com/AntelopeJS/payment-subscriptions/pull/110))
- **engine:** Clear the lease with the outcome when nothing is left to deliver ([#111](https://github.com/AntelopeJS/payment-subscriptions/pull/111))
- **engine:** Claim due subscriptions from the sweep's own read ([#112](https://github.com/AntelopeJS/payment-subscriptions/pull/112))
- **subscriptions:** Refuse a declined signup without asking the provider twice ([#113](https://github.com/AntelopeJS/payment-subscriptions/pull/113))
- **triggers:** Schedule a leased subscription at the end of its lease ([#114](https://github.com/AntelopeJS/payment-subscriptions/pull/114))

### 🩹 Fixes

- Report outages, deliver events after a crash, and cap the sweep timer ([#107](https://github.com/AntelopeJS/payment-subscriptions/pull/107))
- End, charge and create subscriptions as their contract says ([#108](https://github.com/AntelopeJS/payment-subscriptions/pull/108))
- **subscriptions:** Refuse a subscription that cannot be stored before any charge ([#116](https://github.com/AntelopeJS/payment-subscriptions/pull/116))
- **triggers:** Stop the sweep after the charge in progress on shutdown ([#115](https://github.com/AntelopeJS/payment-subscriptions/pull/115))
- **triggers:** Schedule the renewals written while the module stops ([#118](https://github.com/AntelopeJS/payment-subscriptions/pull/118))
- **triggers:** Hand back the due tasks a stopping instance has not run ([#119](https://github.com/AntelopeJS/payment-subscriptions/pull/119))
- **deps:** Move to interface-database 0.5 and interface-payment 0.3 ([#120](https://github.com/AntelopeJS/payment-subscriptions/pull/120))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#104](https://github.com/AntelopeJS/payment-subscriptions/pull/104))
- **deps:** Update antelopejs packages ([#105](https://github.com/AntelopeJS/payment-subscriptions/pull/105))
- **deps:** Update antelopejs packages ([#106](https://github.com/AntelopeJS/payment-subscriptions/pull/106))

### ✅ Tests

- Purge the tests that prove nothing and isolate the rest ([#117](https://github.com/AntelopeJS/payment-subscriptions/pull/117))

### ❤️ Contributors

- Antony Rizzitelli

## v0.1.1

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.1.0...v0.1.1)

### 🔥 Performance

- Read a customer's subscriptions through the customer index ([#100](https://github.com/AntelopeJS/payment-subscriptions/pull/100))
- Read due subscriptions through the dueAt index ([#101](https://github.com/AntelopeJS/payment-subscriptions/pull/101))

### 🩹 Fixes

- **records:** Create the default schema instance before the first read ([#102](https://github.com/AntelopeJS/payment-subscriptions/pull/102))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.7 ([#93](https://github.com/AntelopeJS/payment-subscriptions/pull/93))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.8 ([#95](https://github.com/AntelopeJS/payment-subscriptions/pull/95))
- **deps:** Update antelopejs packages ([#96](https://github.com/AntelopeJS/payment-subscriptions/pull/96))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.9 ([#98](https://github.com/AntelopeJS/payment-subscriptions/pull/98))
- **deps:** Update antelopejs packages ([#97](https://github.com/AntelopeJS/payment-subscriptions/pull/97))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.10 ([#99](https://github.com/AntelopeJS/payment-subscriptions/pull/99))

### ❤️ Contributors

- Antony Rizzitelli

## v0.1.0

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.8...v0.1.0)

### 🩹 Fixes

- **deps:** Update antelopejs packages ([#94](https://github.com/AntelopeJS/payment-subscriptions/pull/94))

### 📖 Documentation

- Use @antelopejs/stripe ~1.3.0 in README ([#91](https://github.com/AntelopeJS/payment-subscriptions/pull/91))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#84](https://github.com/AntelopeJS/payment-subscriptions/pull/84))
- **deps:** Update antelopejs tooling configs ([#85](https://github.com/AntelopeJS/payment-subscriptions/pull/85))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.22 ([#86](https://github.com/AntelopeJS/payment-subscriptions/pull/86))
- **deps:** Update dependency @types/node to ^22.20.7 ([#87](https://github.com/AntelopeJS/payment-subscriptions/pull/87))
- **deps:** Update non-major dependencies ([#88](https://github.com/AntelopeJS/payment-subscriptions/pull/88))
- **deps:** Update antelopejs packages ([#89](https://github.com/AntelopeJS/payment-subscriptions/pull/89))
- **deps:** Update dependency @antelopejs/tooling-configs to ~0.11.0 ([#90](https://github.com/AntelopeJS/payment-subscriptions/pull/90))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.2 ([#92](https://github.com/AntelopeJS/payment-subscriptions/pull/92))

### ❤️ Contributors

- Antony Rizzitelli

## v0.0.8

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.7...v0.0.8)

### 📦 Build

- **deps:** Bump tooling-configs to 0.10.15 and sync the runner expression ([#77](https://github.com/AntelopeJS/payment-subscriptions/pull/77))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.24.12 ([#79](https://github.com/AntelopeJS/payment-subscriptions/pull/79))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.16 ([#80](https://github.com/AntelopeJS/payment-subscriptions/pull/80))
- **deps:** Update dependency @antelopejs/core to ~1.25.0 ([#82](https://github.com/AntelopeJS/payment-subscriptions/pull/82))
- **deps:** Update dependency @antelopejs/core to v1.25.2 ([#83](https://github.com/AntelopeJS/payment-subscriptions/pull/83))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.19 ([#81](https://github.com/AntelopeJS/payment-subscriptions/pull/81))

### ✅ Tests

- **events:** Assert a rejected delivery waits out errorBackoffMs ([#75](https://github.com/AntelopeJS/payment-subscriptions/pull/75))
- **refusals:** Renew only the record under test through the retry policy ([#76](https://github.com/AntelopeJS/payment-subscriptions/pull/76))
- **events:** Delay each recorded delivery so a read before drain fails every run ([#78](https://github.com/AntelopeJS/payment-subscriptions/pull/78))

### ❤️ Contributors

- Antony Rizzitelli

## v0.0.7

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.6...v0.0.7)

### 🩹 Fixes

- **engine:** Deliver an event raised during a delivery without the error backoff ([#73](https://github.com/AntelopeJS/payment-subscriptions/pull/73))

### 📖 Documentation

- Drop retired verify tooling from formal-billing-lease skill ([#61](https://github.com/AntelopeJS/payment-subscriptions/pull/61))

### 📦 Build

- **deps:** Move to the 15 November interface-database, mongodb and core releases ([#52](https://github.com/AntelopeJS/payment-subscriptions/pull/52))
- Move to @antelopejs/tooling-configs 0.8 and the three-tier CI ([#54](https://github.com/AntelopeJS/payment-subscriptions/pull/54))
- **ci:** Move to trunk CI with the merge queue ([#56](https://github.com/AntelopeJS/payment-subscriptions/pull/56))
- Adopt tooling-configs 0.10.7 and pnpm 10.34.9 with a 24-hour release age ([#66](https://github.com/AntelopeJS/payment-subscriptions/pull/66))
- **ci:** Adopt tooling-configs 0.10.12 and sync the guardrails ([#70](https://github.com/AntelopeJS/payment-subscriptions/pull/70))
- **deps:** Bump tooling-configs to 0.10.14 and sync the guardrails ([#74](https://github.com/AntelopeJS/payment-subscriptions/pull/74))

### 🏡 Chore

- Adopt tooling-configs 0.10 and drop non-null assertions ([#62](https://github.com/AntelopeJS/payment-subscriptions/pull/62))
- **deps:** Pin dependencies ([#64](https://github.com/AntelopeJS/payment-subscriptions/pull/64))
- **deps:** Update dependency @antelopejs/core to v1.24.8 ([#65](https://github.com/AntelopeJS/payment-subscriptions/pull/65))
- **deps:** Update dependency @antelopejs/redis to v1.1.3 ([#68](https://github.com/AntelopeJS/payment-subscriptions/pull/68))
- **deps:** Bump @antelopejs/mongodb to 1.8.15 with interface-database 0.4.4 ([#69](https://github.com/AntelopeJS/payment-subscriptions/pull/69))
- **deps:** Update dependency @antelopejs/core to v1.24.9 ([#72](https://github.com/AntelopeJS/payment-subscriptions/pull/72))
- **deps:** Update antelopejs tooling configs ([#71](https://github.com/AntelopeJS/payment-subscriptions/pull/71))

### ✅ Tests

- Settle the fallback stuck-subscription test before asserting ([#57](https://github.com/AntelopeJS/payment-subscriptions/pull/57))
- Deliver the settled write's events before settleOn returns ([#63](https://github.com/AntelopeJS/payment-subscriptions/pull/63))

### 🤖 CI

- Re-sync the AntelopeJS pack for the release app ([#58](https://github.com/AntelopeJS/payment-subscriptions/pull/58))
- Stop forwarding the retired RELEASE_GITHUB_TOKEN ([#60](https://github.com/AntelopeJS/payment-subscriptions/pull/60))

### ❤️ Contributors

- Antony Rizzitelli

## v0.0.6

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.5...v0.0.6)

### 📖 Documentation

- **readme:** Adopt the AntelopeJS framework README style ([#45](https://github.com/AntelopeJS/payment-subscriptions/pull/45))
- **agents:** Name the pinned core 1.21.0 and recheck its exit hang ([#46](https://github.com/AntelopeJS/payment-subscriptions/pull/46))
- **readme:** Use ~ ranges on the newest stripe and mongodb minors ([#51](https://github.com/AntelopeJS/payment-subscriptions/pull/51))

### 📦 Build

- **deps:** Require interface-redis-scheduler 0.0.12 and drop the test exit workaround ([#48](https://github.com/AntelopeJS/payment-subscriptions/pull/48))
- **deps:** ⚠️  Cap @antelopejs ranges on the newest published minors ([#50](https://github.com/AntelopeJS/payment-subscriptions/pull/50))

### ✅ Tests

- Deliver a new subscription's events before the clock moves ([#49](https://github.com/AntelopeJS/payment-subscriptions/pull/49))

### 🤖 CI

- Run the checks and tests on Windows beside Linux ([#47](https://github.com/AntelopeJS/payment-subscriptions/pull/47))

#### ⚠️ Breaking Changes

- **deps:** ⚠️  Cap @antelopejs ranges on the newest published minors ([#50](https://github.com/AntelopeJS/payment-subscriptions/pull/50))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.0.5

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.4...v0.0.5)

### 🩹 Fixes

- **verify:** Cover the files every journey loads ([#39](https://github.com/AntelopeJS/payment-subscriptions/pull/39))
- **cancel:** Reject Object.prototype names as the cancellation timing ([#41](https://github.com/AntelopeJS/payment-subscriptions/pull/41))

### 📦 Build

- **deps:** Bump @antelopejs packages to the 2026-11-06 releases ([#35](https://github.com/AntelopeJS/payment-subscriptions/pull/35))
- **deps:** Bump @antelopejs/tooling-configs to 0.3.4 ([#36](https://github.com/AntelopeJS/payment-subscriptions/pull/36))
- **deps:** Bump @antelopejs/tooling-configs to 0.4.0 ([#42](https://github.com/AntelopeJS/payment-subscriptions/pull/42))
- **deps:** Wire the interface-ranges lint and align interface floors ([#40](https://github.com/AntelopeJS/payment-subscriptions/pull/40))
- **deps:** Bump @antelopejs/tooling-configs to 0.5.0 ([#43](https://github.com/AntelopeJS/payment-subscriptions/pull/43))
- **deps:** Bump @antelopejs/tooling-configs to 0.5.1 ([#44](https://github.com/AntelopeJS/payment-subscriptions/pull/44))

### 🏡 Chore

- Land the cleanup campaign on main ([#31](https://github.com/AntelopeJS/payment-subscriptions/pull/31))
- **verify:** Remove seeded runs from the verification skill ([#32](https://github.com/AntelopeJS/payment-subscriptions/pull/32))
- **ci:** Remove the weekly mutation caller ([#33](https://github.com/AntelopeJS/payment-subscriptions/pull/33))

### 🤖 CI

- Call ci-node.yml@v1 ([#34](https://github.com/AntelopeJS/payment-subscriptions/pull/34))
- Cache the compiled Redis test binary ([#37](https://github.com/AntelopeJS/payment-subscriptions/pull/37))
- Persist formal-check results between runs ([#38](https://github.com/AntelopeJS/payment-subscriptions/pull/38))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.0.4

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.3...v0.0.4)

### 🚀 Enhancements

- **skills:** Add the verify-module verification skill ([#14](https://github.com/AntelopeJS/payment-subscriptions/pull/14))

### 🩹 Fixes

- **skills:** Make the verify containments catch their doors ([#15](https://github.com/AntelopeJS/payment-subscriptions/pull/15))

### 📖 Documentation

- **readme:** Use one Discord invite ([#22](https://github.com/AntelopeJS/payment-subscriptions/pull/22))
- **github:** Send questions and ideas to Discord ([#23](https://github.com/AntelopeJS/payment-subscriptions/pull/23))
- **readme:** Link the package to AntelopeJS and AntelopeJS DMS ([c2f91de](https://github.com/AntelopeJS/payment-subscriptions/commit/c2f91de))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.2.17 ([#16](https://github.com/AntelopeJS/payment-subscriptions/pull/16))

### 🏡 Chore

- Land the cleanup campaign on main ([#29](https://github.com/AntelopeJS/payment-subscriptions/pull/29))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.0.3

[compare changes](https://github.com/AntelopeJS/payment-subscriptions/compare/v0.0.2...v0.0.3)

### 🩹 Fixes

- **triggers:** Ignore Redis tasks while the trigger is stopped ([#7](https://github.com/AntelopeJS/payment-subscriptions/pull/7))

### 💅 Refactors

- Clean the repo with the guardrail pack ([#13](https://github.com/AntelopeJS/payment-subscriptions/pull/13))

### 📦 Build

- **deps:** Adopt @antelopejs/interface-database 0.2.0 ([#9](https://github.com/AntelopeJS/payment-subscriptions/pull/9))
- **deps:** Adopt @antelopejs/interface-subscriptions 0.1.0 ([#10](https://github.com/AntelopeJS/payment-subscriptions/pull/10))

### 🏡 Chore

- Align public documentation and repository standards ([#4](https://github.com/AntelopeJS/payment-subscriptions/pull/4))
- Adopt the guardrail pack from tooling-configs 0.2.0 ([#5](https://github.com/AntelopeJS/payment-subscriptions/pull/5))
- Configure Renovate with the shared preset ([#6](https://github.com/AntelopeJS/payment-subscriptions/pull/6))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.0.2


### 🚀 Enhancements

- Generic subscriptions on any payment provider, with its own renewal clock ([3faaa26](https://github.com/AntelopeJS/payment-subscriptions/commit/3faaa26))

### 🩹 Fixes

- Refusals decline, cancelled subscriptions never charge again, in-doubt retries keep their method ([37cab6b](https://github.com/AntelopeJS/payment-subscriptions/commit/37cab6b))
- Bound uncertain subscription charge recovery ([#3](https://github.com/AntelopeJS/payment-subscriptions/pull/3))

### 💅 Refactors

- Keep TSDoc to the public surface, and drive the Redis trigger in the suite ([89c339f](https://github.com/AntelopeJS/payment-subscriptions/commit/89c339f))
- Validate requests with the interface's own rules ([f08a792](https://github.com/AntelopeJS/payment-subscriptions/commit/f08a792))

### 📖 Documentation

- Refusals, in-doubt charges, stalls and abandoned creations ([a1931ba](https://github.com/AntelopeJS/payment-subscriptions/commit/a1931ba))
- Choosing between this module and a native implementation ([bdb266c](https://github.com/AntelopeJS/payment-subscriptions/commit/bdb266c))
- **agents:** Simplify repository guidance ([#2](https://github.com/AntelopeJS/payment-subscriptions/pull/2))

### ✅ Tests

- A stale outcome does not move a renewal twice ([b9fd24e](https://github.com/AntelopeJS/payment-subscriptions/commit/b9fd24e))
- A stale outage outcome must not bring the next renewal forward ([f781cae](https://github.com/AntelopeJS/payment-subscriptions/commit/f781cae))
- Split the instance tests by what they show ([8a53b7c](https://github.com/AntelopeJS/payment-subscriptions/commit/8a53b7c))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>
- Thomasims <thomas@antelopejs.com>

