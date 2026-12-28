module Markvi.Domain.Config.VimMapping
(VimMapping(..))
where

import Markvi.Domain.Config.VimContext (VimContext)
import Data.Text (Text)

{-
The VimMapping structure represents one custom editor keybinding, equivalent to
Vim :nmap / :imap / :vmap ([keymap.normal], [keymap.insert], [keymap.visual]).

- @context: mode where it applies. See @VimMapping.
- @lhs: trigger key sequence (left-hand side). e.g. "H" or "jk".
- @rhs: replacement keys/command (right-hand side). e.g. "^" or "<Esc>".
-}

data VimMapping = VimMapping
    { context :: VimContext
    , lhs :: Text
    , rhs :: Text }
