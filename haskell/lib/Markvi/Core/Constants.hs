{-# LANGUAGE OverloadedStrings #-}
module Markvi.Core.Constants
(hostname
, sseHeartbeatMs
, viewPrefix
, filesPrefix
, configURL
, treeURL
, filesURL
, moveURL
, searchURL
, resolveURL
, backlinksURL
, eventsURL
, leaderActions
, defaultLeaderKeys)
where

import Data.Text (Text)

-- local bind address for the server.
hostname :: Text
hostname = "127.0.0.1"

-- SSE keepalive interval (25 s).
sseHeartbeatMs :: Int
sseHeartbeatMs = 25000

-- @viewPrefix: URL prefix for rendered notes.
-- @filesPrefix: URL for static/raw files.
viewPrefix, filesPrefix :: Text
viewPrefix = "/view/"
filesPrefix = "/files/"

-- @configURL: config read/update endpoint.
-- @treeURL: file tree endpoint.
-- @filesURL: file read/write endpoint.
-- @moveURL: file move/rename endpoint.
-- @searchURL: search endpoint.
-- @resolveURL: wiki-link/reference resolution endpoint.
-- @backlinksURL: backlinks endpoint.
-- @eventsURL: SSE events stream endpoint.
configURL, treeURL, filesURL, moveURL, searchURL,
    resolveURL, backlinksURL, eventsURL:: Text
configURL = "/api/config"
treeURL = "/api/tree"
filesURL = "/api/file"
moveURL = "/api/move"
searchURL = "/api/search"
resolveURL = "/api/resolve"
backlinksURL = "/api/backlinks"
eventsURL = "/api/events"

-- The leader action names, shared with the frontend.
leaderActions :: [Text]
leaderActions = ["find", "grep", "recent",
    "alternate", "toc", "backlinks", "close"]

-- Default (key after leader, action) pairs.
-- e.g. ("f", "find"), ("/", "grep"), ("x", "close").
defaultLeaderKeys :: [(Text, Text)]
defaultLeaderKeys = [("f", "find"), ("/", "grep"), ("r", "recent"),
    ("a", "alternate"), ("t", "toc"), ("b", "backlinks"), ("x", "close")]
