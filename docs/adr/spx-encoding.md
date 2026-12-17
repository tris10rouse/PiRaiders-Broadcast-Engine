# Preserve legacy SPX character encoding

Accepted for compatibility.

Upstream origin: SPX added this helper to fix its issue #5 (special characters). The legacy helper substitutes numeric HTML entities for backslashes and double quotes before URI encoding. Changing the order can change what the downstream decoder receives. Check special-character round trips against the SPX integration before simplifying either side.
