# Sandbox receipt verification for 0.3.0

The Captain committed the trusted Ed25519 public key at `.tenet/keys/sandbox-2026-12.pub` on sandbox main ([f92d5fd](https://github.com/vedprakash-m/tenet-sandbox/commit/f92d5fde2fa6d1b5217209bdc9f9a3a1f6b01243)) on the Owner's instruction. It is byte-identical to the key published in the sandbox README since `a0d1530` (2026-12-09). See L-0060 item 5 ([#207](https://github.com/vedprakash-m/tenet/pull/207)). The verifier used that public key alone with the explicit key ID `sandbox-2026-12` and checked each envelope's signature and evidence path.

All 54 receipts in the [rc.4 evidence snapshot](rc2-sandbox-evidence.md#rc4-live-replay) verified. The fetched evidence ref, `63f2f824aa5c71abf6f66d1fe0a00d72fb6eda63`, differed from the recorded snapshot `f69d0e888cc41f0311d435049b965616ee3b99c3` by one additional receipt and no changed or removed receipts. That additional receipt also verified.

| Evaluation | Producer run | Attempt | Key ID | Verified |
| --- | --- | --- | --- | --- |
| 159cfcc808047ea7 | 49053091779 | 1 | sandbox-2026-12 | yes |
| f6678bf67bc0103a | 49053069505 | 1 | sandbox-2026-12 | yes |
| c05f2f0f67c8b017 | 49053182537 | 1 | sandbox-2026-12 | yes |
| f63a0fc9590bd6ff | 49009080261 | 1 | sandbox-2026-12 | yes |
| 1bb7c476dee28ef9 | 49053119432 | 1 | sandbox-2026-12 | yes |
| ab0d7758de9e4267 | 49053132795 | 1 | sandbox-2026-12 | yes |
| 88a66eeec5418640 | 49053154758 | 1 | sandbox-2026-12 | yes |
| 5f42f6a12d7c76a9 | 49053097463 | 1 | sandbox-2026-12 | yes |
| 2d077be1bb021780 | 49053176692 | 1 | sandbox-2026-12 | yes |
| 7cad3b8b6c6723f2 | 48741115068 | 1 | sandbox-2026-12 | yes |
| 1ff633b7141777bc | 48947693858 | 1 | sandbox-2026-12 | yes |
| ddf003311b005cac | 48741393591 | 1 | sandbox-2026-12 | yes |
| 6411f77893ed19c0 | 49009150828 | 1 | sandbox-2026-12 | yes |
| 538d4a79256a1670 | 49053061376 | 1 | sandbox-2026-12 | yes |
| 8be164fbbcf00209 | 48947637184 | 1 | sandbox-2026-12 | yes |
| 30d08001a724d9d1 | 49009187552 | 1 | sandbox-2026-12 | yes |
| efd207125a7a7843 | 49053084045 | 1 | sandbox-2026-12 | yes |
| 0b52769b6f39bb4c | 49053140590 | 1 | sandbox-2026-12 | yes |
| 695378742fc464a1 | 49009070275 | 1 | sandbox-2026-12 | yes |
| fe4e9aad3146f33e | 48739092971 | 1 | sandbox-2026-12 | yes |
| 081f69147f187c8a | 49009089059 | 1 | sandbox-2026-12 | yes |
| b85fc31432ba8b55 | 49009062267 | 1 | sandbox-2026-12 | yes |
| f5ca6d0e5a6abcf4 | 48947615303 | 1 | sandbox-2026-12 | yes |
| 7cd897b785b3e7ce | 48740927091 | 1 | sandbox-2026-12 | yes |
| 46a1968c19bb8171 | 49052956137 | 1 | sandbox-2026-12 | yes |
| 84fa64f4b552e3d4 | 48739179894 | 1 | sandbox-2026-12 | yes |
| 6ace74543a5fb8da | 48741518409 | 1 | sandbox-2026-12 | yes |
| fed55a222f639d95 | 49009196438 | 1 | sandbox-2026-12 | yes |
| 89022d40a3dcdd79 | 49009168248 | 1 | sandbox-2026-12 | yes |
| 59ccf08b6fd167b6 | 48740988028 | 1 | sandbox-2026-12 | yes |
| 771a2a7d1c542fe4 | 49053112176 | 1 | sandbox-2026-12 | yes |
| 5cbf35bd188d6020 | 48741145776 | 1 | sandbox-2026-12 | yes |
| 8accaf909c7ecb5a | 48740960777 | 1 | sandbox-2026-12 | yes |
| c30c87a7f8cb94ec | 49053105009 | 1 | sandbox-2026-12 | yes |
| 19fc38fdcb4ac399 | 49053077815 | 1 | sandbox-2026-12 | yes |
| 89c54e40bde00d65 | 48739096206 | 1 | sandbox-2026-12 | yes |
| 0694aadde469aae9 | 48741089620 | 1 | sandbox-2026-12 | yes |
| 034e983dccd420a6 | 49009200951 | 1 | sandbox-2026-12 | yes |
| 7673d13e06b68e01 | 49051177488 | 1 | sandbox-2026-12 | yes |
| 8fa588dd3ece0121 | 49051177488 | 1 | sandbox-2026-12 | yes |
| 639a077a59d70f6b | 48741371941 | 1 | sandbox-2026-12 | yes |
| 249e6af86b0c4d1a | 48740902816 | 1 | sandbox-2026-12 | yes |
| 67cb20f7e285d900 | 49009160924 | 1 | sandbox-2026-12 | yes |
| 122c1780d94bbebe | 48947485849 | 1 | sandbox-2026-12 | yes |
| ad3ec31f54df2ef6 | 49053126270 | 1 | sandbox-2026-12 | yes |
| 107bf01504d07954 | 48741297195 | 1 | sandbox-2026-12 | yes |
| 6f4929016c34c5da | 49008844152 | 1 | sandbox-2026-12 | yes |
| 4cfb01c9a5900504 | 49053054685 | 1 | sandbox-2026-12 | yes |
| b5ad2745af4e13bd | 48741501704 | 1 | sandbox-2026-12 | yes |
| 4745892dc1dad706 | 48451165336 | 1 | sandbox-2026-12 | yes |
| 0003e236df8c3695 | 49053163241 | 1 | sandbox-2026-12 | yes |
| f1556b337a17d3d3 | 49009177790 | 1 | sandbox-2026-12 | yes |
| 5f8c57055e64dff0 | 49009210479 | 1 | sandbox-2026-12 | yes |
| ba25ce023b2f3ab3 | 49053147434 | 1 | sandbox-2026-12 | yes |

## Additional receipt

Evaluation `9d79a78eceda7415`, [producer run 49064674477](https://github.com/vedprakash-m/tenet-sandbox/actions/runs/49064674477), attempt 1, verified with key ID `sandbox-2026-12`.
