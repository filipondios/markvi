{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.Encoding
(utf16Len
, percentDecode)
where

import qualified Data.ByteString as BS
import qualified Data.ByteString.Char8 as C8
import qualified Data.Text as T
import Data.Text (Text)
import Data.Text.Encoding (decodeUtf8', encodeUtf8)
import Data.Char (ord, digitToInt, isHexDigit)
import Data.ByteString (ByteString)


-- | Count UTF-16 code units, matching the offsets used by JavaScript and
-- CodeMirror. Characters in the BMP count as 1; characters above U+FFFF count
-- as 2 (a surrogate pair).

utf16Len :: Text -> Int
utf16Len = T.foldl' (\acc c ->
    acc + if ord c > 0xFFFF then 2 else 1) 0


-- | Strict percent-decoding. Every "%" must be followed by two ASCII hex digits,
-- and the resulting bytes must form valid UTF-8. Otherwise returns 'Nothing'
-- (there is no lenient fallback).
--
-- An example of its use can be percentDecode "a%20b.md", that would produce
-- Just "a b.md", or percentDecode "a%ZZb" that would return Nothing.

percentDecode :: Text -> Maybe Text
percentDecode value = case C8.split '%' (encodeUtf8 value) of
    [] -> Just ""
    (plain : escaped) -> do
        decoded <- traverse unescape escaped
        either (const Nothing) Just (decodeUtf8' $ BS.concat $ (plain:decoded))
    where
    unescape :: ByteString -> Maybe ByteString
    unescape chunk = case C8.unpack (BS.take 2 chunk) of
        [hi, lo] -> if isHexDigit hi && isHexDigit lo then
            Just (BS.cons (fromIntegral (16 * digitToInt hi + digitToInt lo))
                (BS.drop 2 chunk))
            else Nothing
        _ -> Nothing
