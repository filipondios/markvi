{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.EncodingTest (tests) where

import Markvi.Core.Encoding (percentDecode, utf16Len)
import Test.HUnit (Test(..), (~:), assertEqual)

tests :: Test
tests = "Encoding" ~: TestList
    [ "utf16Len" ~: TestList
        [ check "empty" 0 (utf16Len "")
        , check "ascii" 3 (utf16Len "abc")
        , check "bmp" 3 (utf16Len "ñ漢字")
        , check "astral" 2 (utf16Len "😀")
        , check "mixed" 4 (utf16Len "a😀b")
        , check "two astral" 4 (utf16Len "😀😀")
        , check "combining mark" 2 (utf16Len "e\769")
        ]
    , "percentDecode" ~: TestList
        [ check "empty" (Just "") (percentDecode "")
        , check "plain" (Just "a/b.md") (percentDecode "a/b.md")
        , check "space" (Just "a b.md") (percentDecode "a%20b.md")
        , check "utf8" (Just "é.md") (percentDecode "%C3%A9.md")
        , check "utf8 emoji" (Just "😀") (percentDecode "%F0%9F%98%80")
        , check "slash" (Just "a/b.md") (percentDecode "a%2Fb.md")
        , check "lowercase hex" (Just "a/b") (percentDecode "a%2fb")
        , check "encoded percent" (Just "100%") (percentDecode "100%25")
        , check "invalid hex" Nothing (percentDecode "a%ZZb")
        , check "truncated end" Nothing (percentDecode "a%")
        , check "truncated one digit" Nothing (percentDecode "a%2")
        , check "double percent" Nothing (percentDecode "a%%20")
        , check "invalid utf8 byte" Nothing (percentDecode "%FF")
        , check "incomplete utf8" Nothing (percentDecode "%C3")
        , check "non-ascii after percent" Nothing (percentDecode "%é")
        ]
    ]
  where
    check :: (Eq a, Show a) => String -> a -> a -> Test
    check name expected actual = TestCase (assertEqual name expected actual)
