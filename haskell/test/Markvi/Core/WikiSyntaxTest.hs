{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.WikiSyntaxTest (tests) where

import Markvi.Core.WikiSyntax (parseWikiLink, wikiLinks)
import Markvi.Domain.Wiki.WikiRef (WikiRef(..))
import Test.HUnit (Test(..), (~:), assertEqual)

tests :: Test
tests = "WikiSyntax" ~: TestList
    [ "parseWikiLink" ~: TestList
        [ check "simple" (Just (WikiRef "Note" "" "")) (parseWikiLink "Note")
        , check "heading" (Just (WikiRef "Note" "Title" "")) (parseWikiLink "Note#Title")
        , check "only heading" (Just (WikiRef "" "Title" "")) (parseWikiLink "#Title")
        , check "alias" (Just (WikiRef "Note" "" "text")) (parseWikiLink "Note|text")
        , check "spaces" (Just (WikiRef "Note" "Sec" "alias")) (parseWikiLink " Note # Sec | alias ")
        , check "empty" Nothing (parseWikiLink "")
        , check "only alias" Nothing (parseWikiLink "|only alias")
        , check "only spaces" Nothing (parseWikiLink "   ")
        , check "open bracket" Nothing (parseWikiLink "a[b")
        , check "close bracket" Nothing (parseWikiLink "a]b")
        , check "newline" Nothing (parseWikiLink "a\nb")
        ]
    , "wikiLinks" ~: TestList
        [ check "none" [] (wikiLinks "")
        , check "two links"
            [ (4, "[[A]]", WikiRef "A" "" "")
            , (14, "[[B|b]]", WikiRef "B" "" "b")
            ]
            (wikiLinks "one [[A]] two [[B|b]] three")
        , check "heading and alias"
            [(0, "[[Note#Sec|alias]]", WikiRef "Note" "Sec" "alias")]
            (wikiLinks "[[Note#Sec|alias]]")
        , check "only heading"
            [(0, "[[#Title]]", WikiRef "" "Title" "")]
            (wikiLinks "[[#Title]]")
        , check "invalid candidate keeps offset"
            [(16, "[[A]]", WikiRef "A" "" "")]
            (wikiLinks "[[|only alias]] [[A]]")
        , check "newline in candidate"
            [(8, "[[A]]", WikiRef "A" "" "")]
            (wikiLinks "[[a\nb]] [[A]]")
        , check "utf16 offset"
            [(3, "[[A]]", WikiRef "A" "" "")]
            (wikiLinks "😀 [[A]]")
        , check "adjacent"
            [ (0, "[[A]]", WikiRef "A" "" "")
            , (6, "[[B]]", WikiRef "B" "" "")
            ]
            (wikiLinks "[[A]] [[B]]")
        , check "blank link" [] (wikiLinks "[[   ]]")
        , check "trailing bracket"
            [(0, "[[A]]", WikiRef "A" "" "")]
            (wikiLinks "[[A]]]")
        ]
    ]
  where
    check :: (Eq a, Show a) => String -> a -> a -> Test
    check name expected actual = TestCase (assertEqual name expected actual)
