module Markvi.Domain.Config.VimContext
(VimContext(..))
where

-- Code editor modes, same as the Vim modes
data VimContext = Normal | Insert | Visual
