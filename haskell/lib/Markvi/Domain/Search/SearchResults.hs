module Markvi.Domain.Search.SearchResults
(SearchResults(..))
where

import Markvi.Domain.Search.SearchHit (SearchHit)

{-
The SearchResults structure represents the response payload for a text search.

- @results: hits in scan order, capped per file and overall.
- @truncated: true when a per-file or total limit was reached (or the scan
  stopped early), so additional matches may exist.
-}

data SearchResults = SearchResults
    { results :: [SearchHit]
    , truncated :: Bool }
