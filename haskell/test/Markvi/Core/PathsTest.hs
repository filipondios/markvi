{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.PathsTest (tests) where

import Markvi.Core.Paths (isMarkdownPath, isSafePath, joinRelative, normalizePath)
import Test.HUnit (Test(..), (~:), assertEqual)

tests :: Test
tests = "Paths" ~: TestList
    [ "normalizePath" ~: TestList
        [ check "backslash" "a/b.md" (normalizePath "a\\b.md")
        , check "dot" "a.md" (normalizePath "./a.md")
        , check "slashes" "a.md" (normalizePath "//a.md")
        , check "mixed" "a/b.md" (normalizePath "./a\\b.md")
        ]
    , "isMarkdownPath" ~: TestList
        [ check "upper" True (isMarkdownPath "A.MD")
        , check "txt" False (isMarkdownPath "a.txt")
        , check "bare" True (isMarkdownPath ".md")
        ]
    , "isSafePath" ~: TestList
        [ check "ok" True (isSafePath "a/b.md")
        , check "dotdot" False (isSafePath "../secret.md")
        , check "hidden" False (isSafePath ".hidden.md")
        , check "backslash" False (isSafePath "a\\b.md")
        , check "double slash" False (isSafePath "a//b.md")
        , check "empty" False (isSafePath "")
        , check "txt" False (isSafePath "a.txt")
        ]
    , "joinRelative" ~: TestList
        [ check "parent" (Just "a/c.md") (joinRelative "a/b/" "../c.md")
        , check "dot" (Just "a/y") (joinRelative "a/" "./x/../y")
        , check "root" (Just "x.md") (joinRelative "" "x.md")
        , check "escape" Nothing (joinRelative "a/" "../../x")
        ]
    ]
  where
    check :: (Eq a, Show a) => String -> a -> a -> Test
    check name expected actual = TestCase (assertEqual name expected actual)
