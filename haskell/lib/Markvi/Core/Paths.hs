{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.Paths
(normalizePath
, isMarkdownPath
, isSafePath
, joinRelative)
where

import qualified Data.Text as T
import Data.Text (Text)
import Data.Maybe (fromMaybe)
import Data.List (isSuffixOf)
import Data.Char (toLower)


-- | Normalise a wiki path: convert backslashes to slashes, drop a leading
-- @"./"@, then strip any remaining leading slashes.
--
-- For example, normalizePath "./a\\b.md" would produce "a/b.md" and the call
-- normalizePath "//a.md" will produce "a.md".

normalizePath :: Text -> Text
normalizePath path =
    let step1 = T.replace "\\" "/" path
        step2 = fromMaybe step1 (T.stripPrefix "./" step1)
    in T.dropWhile (== '/') step2


-- | Verifies if a 'FilePath' ends in ".md", ignoring ASCII case.
isMarkdownPath :: FilePath -> Bool
isMarkdownPath path = ".md" `isSuffixOf` map toLower path


-- | Verifies if a wiki path is safe to serve or write. It must end in ".md",
-- must not start with "/" or contain NUL or backslashes, and every segment
-- split on "/" must be non-empty, not ".." and not start with ".". It also
-- returns 'False' for empty input.
--
-- For example, isSafePath "a/b.md" would produce a True value and the call
-- isSafePath "../secret.md" would produce a False value.

isSafePath :: Text -> Bool
isSafePath path = isMarkdownPath (T.unpack path)
    && not (T.isPrefixOf "/" path)
    && not (T.isInfixOf "\0" path)
    && not (T.isInfixOf "\\" path)
    && all (\x -> not (T.null x) && x /= ".." && not (T.isPrefixOf "." x))
        (T.splitOn "/" path)


-- | Joins a base and a relative path, resolving "." and ".." segments.
-- Returns 'Nothing' if ".." would escape above the root directory.
--
-- An example of use is joinRelative "a/b/" "../c.md", that would produce
-- Just "a/c.md", and joinRelative "a/" "../../x" would produce Nothing.

joinRelative :: Text -> Text -> Maybe Text
joinRelative a b = go [] (T.splitOn "/" (a <> b))
    where
    go stack [] = Just (T.intercalate "/" (reverse stack))
    go stack (seg:rest)
        | T.null seg || seg == "." = go stack rest
        | seg == ".." = case stack of
            (_:xs) -> go xs rest
            [] -> Nothing
        | otherwise = go (seg:stack) rest;
