module Markvi.Domain.Search.SearchHit
(SearchHit(..))
where

import Data.Text (Text)

{-
The SearchHit struture represents one matching line in a file.

- @path: relative path of the Markdown file inside the notes root.
- @line: 1-based line number.
- @text: trimmed snippet of that line around the match.
- @matches: UTF-16 code-unit ranges [start, end) inside text for each literal
  match, matching browser JS string offsets.
-}

data SearchHit = SearchHit
    { path :: Text
    , line :: Int
    , text :: Text
    , matches :: [(Int, Int)]  }
