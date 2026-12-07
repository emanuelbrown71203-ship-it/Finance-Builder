# New accounts at a bank already linked (design)

**Why.** The owner opens new SoFi vaults. Each one is a new account under the same SoFi sign-in, so it
must never use another of the bank-data plan's 10 connections, but the bank-data service only shares a
new account once the person says yes, through an "update" of that connection. Passbook offered that
step only for a broken connection.

**Approved approach (the owner said yes):**
- When Plaid says a linked bank has a new account (`ITEM` / `NEW_ACCOUNTS_AVAILABLE`), the connection is
  marked (`items.new_accounts_at`), and Home's "Needs a look" shows **"New <bank> account found"**
  ("Tap to add it. Same connection, no extra bank slot."), opening `/accounts?add=<connection>`.
- On Accounts, each bank has **"Choose accounts"** (also when nothing was flagged: the webhook isn't
  sent for every bank), opening that bank's sign-in in update mode with account selection
  (`update.account_selection_enabled`). The same connection is kept: no new connection, no bank slot
  used, nothing billed per connection. Afterwards the accounts are read again and the mark is cleared.
- Look-only views can't start it (the link route isn't marked for them). Sample mode: "comes with your
  own account", like linking a bank.

**Approaches considered:** a monthly check of every connection for new accounts (no such call; would
need update mode anyway) and automatic adding (not possible: the person has to choose). Dropped.

**Left to the builder:** wording details, test design.
