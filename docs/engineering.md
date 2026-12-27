# What happens when the recovery reply is lost?

Two print jobs each need four ticks. With one shared press only one job owns a lock after the first tick. With a press per job both can run. In each configuration the test discards in-memory state while a job is running, recovers it and sends the same recovery request again.

~~~sh
npm ci
npm test -- src/tests/recovery-delivery.test.ts
~~~

| Delivery pattern | Required outcome |
| --- | --- |
| Retry in the running session | The original receipt returns with fromCache set and applied false |
| Export and import the recovered run | The log reconstructs the receipt including the original event count |
| Lose the reply and crash again | Rebuild memory once without another recovery event |
| Retry a file import after advancing the clock | Keep the newer progress in the active session |

Previously the dispatcher saved success on the old engine after import or recovery had replaced it. Recording the result on the active engine fixes immediate retries. A second crash requires another check after the event log has been replayed. The experiment compares the event sequence as well as task states.

The simulator uses a virtual clock and an in-memory crash. A valid snapshot identifies the reported recovery point. This implementation reconstructs state from the full event log in every case. Import receipts live only in memory because the file format has no import event. Supply one unique command ID for each distinct request and reuse it only for retries.

[Regression tests](../src/tests/recovery-delivery.test.ts) · [Recovery code](../src/persistence/recovery.ts)

[Baseline d17fce7](https://github.com/dassin-alan/runforge/tree/d17fce7ba01ba90379fe16e69fb3d118e7fc1c06) · AI assistance was used for this change and its tests. This work extends an existing engineering benchmark. The maintainer confirmed public maintenance of these changes. Existing package attribution and license statements remain in place.
