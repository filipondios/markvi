{-# LANGUAGE OverloadedStrings #-}
{-# LANGUAGE BangPatterns #-}
module Markvi.Core.WikiSyntax
(parseWikiLink
, wikiLinks)
where

import Markvi.Domain.Wiki.WikiRef (WikiRef(WikiRef))
import Data.Text (Text)
import qualified Data.Text as T
import Markvi.Core.Encoding (utf16Len)


-- | Parse the content between '[[' and ']]' with the same grammar as the
-- frontend regex. '[', ']' and newline are forbidden. The alias is taken
-- after the first '|' and the heading after the first '#' in the part before
-- it. Returns 'Nothing' when both target and heading are empty.
--
-- An example could be parseWikiLink "Note#Title|text" thats would produce
-- Just (WikiRef {target = "Note", heading = "Title", alias = "text"}) while
-- parseWikiLink "" would produce Nothing.

parseWikiLink :: Text -> Maybe WikiRef
parseWikiLink inner
    | T.any (`T.elem` "[]\n") inner  = Nothing
    | otherwise =
        let (before, a) = T.break (== '|') inner
            alias = T.strip $ maybe T.empty id (T.stripPrefix "|" a)
            (target, b) = T.break (== '#') before
            heading = T.strip $ maybe T.empty id (T.stripPrefix "#" b)
            stripTarget = T.strip target
        in if stripTarget == "" && heading == "" then Nothing else
            Just $ WikiRef stripTarget heading alias


-- | Find the next "[[" in "text". Returns Just (before, fromOpening), where
-- "before" is the prefix preceding the opening and "fromOpening" starts at
-- "[[". 'Nothing' when no opening remains.

nextOpening :: Text -> Maybe (Text, Text)
nextOpening text
    | T.null rest = Nothing
    | otherwise = Just (before, rest)
    where (before, rest) = T.breakOn "[[" text


-- | Match the closing "]]" of a candidate, given the text immediately after
-- "[[". Stops at the first "[", "]" or newline. Returns Just (inner, rest)
-- only when that delimiter is "]]", with "rest" everything after it.

matchClosing :: Text -> Maybe (Text, Text)
matchClosing text =
    let (inner, rest) = T.break (`elem` ['[', '\n', ']']) text
    in (\after -> (inner, after)) <$> T.stripPrefix "]]" rest


-- | Build a (UTF-16 offset, raw match, 'WikiRef') triple from a candidate's
-- "offset", its full "raw" text ([[...]]) and its "inner" content.
-- Returns 'Nothing' when 'parseWikiLink' rejects "inner".

toMatch :: Int -> Text -> Text -> Maybe (Int, Text, WikiRef)
toMatch offset raw inner = (\x -> (offset, raw, x)) <$> parseWikiLink inner


-- | All "[[...]]" matches in a text as (UTF-16 offset, raw match, 'WikiRef')
-- triples. Offsets are UTF-16 code units, as used by JavaScript and CodeMirror.
-- The scan is linear: a candidate stops at the first "[", "]" or newline after
-- "[[", so invalid links are skipped without losing later matches.
--
-- An example of its use is wikiLinks "one [[A]] two [[B|b]] three", that would
-- produce [(4,"[[A]]",WikiRef {target = "A", heading = "", alias = ""}),
-- (14,"[[B|b]]",WikiRef {target = "B", heading = "", alias = "b"})].

wikiLinks :: Text -> [(Int, Text, WikiRef)]
wikiLinks = go 0
    where go !offset text =
            case nextOpening text of
                Nothing -> []
                Just (before, opening) ->
                    let !start = offset + utf16Len before
                    in case matchClosing (T.drop 2 opening) of
                        Just (inner, rest) ->
                            let others = go (start + 4 + utf16Len inner) rest
                            in maybe others (: others)
                                (toMatch start (T.take
                                    (4 + T.length inner) opening) inner)
                        Nothing -> go (start + 1) (T.drop 1 opening)
