module Markvi.Domain.Config.LeaderBinding
(LeaderBinding(..))
where

import Data.Text (Text)

{-
The LeaderBinding structure represents one shortcut triggered after the leader
key ([keymap.leader]), can be readed as keys => action.

- @keys: key sequence after the leader (up to 4 keys, e.g. ["f"], ["g","t"]).
- @action:  named action (find, grep, recent, alternate, toc, backlinks, close),
  a ":" command such as ":e diary.md", or "none" to unbind.
-}

data LeaderBinding = LeaderBinding
    { keys :: [Text]
    , action :: Text }
