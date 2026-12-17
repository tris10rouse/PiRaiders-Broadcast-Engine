# Read a tray tree again while a process in it is not yet whole

Accepted for the Windows tray proof (Q-140).

While a process under the tray starts or exits, Windows can list it with no image path or no creation time. The process table's identity check then throws (`IMAGE_MISSING` or `CREATION_MISSING`). #264's bench job failed RESTART this way (`OP_FAILED`, `TREE`, `IMAGE_MISSING`), most likely while the old app was exiting.

The Windows `tree` op marks only those two reasons as `incomplete`. The proof reads such a tree again every poll, within the `gone` bound (30 s). A tree still not whole at the bound fails `TREE_INCOMPLETE`, with the op and the reason kept. Nothing incomplete is ever accepted as a tree, and every other identity failure (an invalid image, a duplicate process id, a missing tray) still fails at once.
