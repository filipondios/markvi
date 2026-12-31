module Markvi.Domain.Wiki.WikiRef
(WikiRef(..))
where

import Data.Text (Text)

{-
The WikiRef structure represents the parsed form of a [[...]] wiki link.
Example: [[Notes/Intro#Summary|see intro]] -> target = "Notes/Intro",
heading = "Summary", alias = "see intro".

- @target: document name or path before #/|, trimmed. Empty for same-document
  links like [[#Intro]].
- @heading: section after #, trimmed. Empty when no section is given.
- @alias: display text after |, trimmed. Empty means show the target name.
-}

data WikiRef = WikiRef
    { target :: Text
    , heading :: Text
    , alias :: Text }
    deriving (Eq, Show)
