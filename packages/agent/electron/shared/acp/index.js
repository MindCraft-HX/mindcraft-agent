'use strict';

const { AcpClient } = require('./acpClient');
const {
  AcpPermissionHandler,
  PERMISSION_POLICIES,
  selectedOutcome,
  cancelledOutcome,
  optionIdFor,
} = require('./acpPermission');
const {
  JsonRpcConnection,
  JsonRpcError,
  AcpTransportError,
  AcpRequestTimeoutError,
  AcpConnectionClosedError,
  NdjsonSplitter,
  maskCredentialText,
  tailOfText,
  isWindowsCommandShim,
  terminateProcessTree,
} = require('./jsonRpcConnection');
const schema = require('./acpSchema');

module.exports = {
  AcpClient,
  AcpPermissionHandler,
  PERMISSION_POLICIES,
  selectedOutcome,
  cancelledOutcome,
  optionIdFor,
  JsonRpcConnection,
  JsonRpcError,
  AcpTransportError,
  AcpRequestTimeoutError,
  AcpConnectionClosedError,
  NdjsonSplitter,
  maskCredentialText,
  tailOfText,
  isWindowsCommandShim,
  terminateProcessTree,
  ...schema,
};
