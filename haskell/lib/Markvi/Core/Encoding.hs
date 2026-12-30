{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.Encoding
where

import Data.Word (Word8)
import qualified Data.ByteString as BS
import qualified Data.Text as T
import Data.Text (Text)
import Data.Text.Encoding (decodeUtf8', encodeUtf8)
import Data.Char (ord)


utf16Len :: Text -> Int
utf16Len = T.foldl' (\acc c ->
    acc + if ord c > 0xFFFF then 2 else 1) 0


percentDecode :: Text -> Maybe Text