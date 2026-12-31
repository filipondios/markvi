{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.CaseSensivity
(isCaseSensitive)
where

import Data.Text (Text)
import qualified Data.Text as T

-- | A query is case-sensitive when it does not match its lowercase version.
isCaseSensitive :: Text -> Bool
isCaseSensitive x = (T.toLower x) == x
