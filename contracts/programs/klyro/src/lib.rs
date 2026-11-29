//! Klyro: a passkey smart account for Solana.
//!
//! Every state change is authorized by a P-256 (WebAuthn or browser-key) signature.
//! The signature is checked by the `Secp256r1SigVerify` precompile instruction that
//! must sit immediately before the Klyro instruction. Klyro then reads that
//! instruction through the instructions sysvar and checks that:
//!   * the precompile verified the registered signer's public key,
//!   * the signed bytes are `authenticatorData || sha256(clientDataJSON)` from this instruction,
//!   * authenticatorData carries the registered rpIdHash and the UP and UV flags,
//!   * clientDataJSON is a `webauthn.get` ceremony whose challenge is
//!     `base64url(sha256(action message))`, where the action message is rebuilt here
//!     from this instruction's own arguments and account keys.
//!
//! Nothing a relayer or paymaster controls can change what the user signed: the
//! recipient, amount, mint, token program, account, chain, program and nonce are all
//! inside the message. A replay is stopped by the per-account nonce.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use solana_sha256_hasher::hash;

declare_id!("FS8swgfEkpwJs865QnXCXabXQCrbe44bz8PHUL8wda6b");

pub const SMART_ACCOUNT_SEED: &[u8] = b"smart_account";
pub const VAULT_SEED: &[u8] = b"vault";
/// Domain tag of the signed action format. Bump the version for any layout change.
pub const DOMAIN: &[u8; 8] = b"KLYRO_V1";

#[cfg(feature = "mainnet")]
pub const CHAIN_ID: u8 = 1;
#[cfg(all(not(feature = "mainnet"), not(feature = "localnet")))]
pub const CHAIN_ID: u8 = 2;
#[cfg(all(not(feature = "mainnet"), feature = "localnet"))]
pub const CHAIN_ID: u8 = 3;

pub const OP_CREATE: u8 = 1;
pub const OP_TRANSFER_SOL: u8 = 2;
pub const OP_TRANSFER_TOKEN: u8 = 3;
pub const OP_ADD_SIGNER: u8 = 4;
pub const OP_REMOVE_SIGNER: u8 = 5;
pub const OP_SET_POLICY: u8 = 6;
pub const OP_SET_RECOVERY: u8 = 7;
pub const OP_INIT_RECOVERY: u8 = 8;
pub const OP_CANCEL_RECOVERY: u8 = 9;
pub const OP_CREATE_SESSION: u8 = 10;
pub const OP_REVOKE_SESSION: u8 = 11;
pub const OP_SET_FEE_MODE: u8 = 12;
pub const RECOVERY_SEED: &[u8] = b"recovery";
pub const SESSION_SEED: &[u8] = b"session";
/// Longest a session key may live.
pub const MAX_SESSION_SECS: i64 = 30 * 86_400;

/// Fee modes. AUTO: a sponsor pays, or the vault pays a signed fee when sponsorship runs out.
/// SPONSORED: the vault never pays fees. VAULT: every action pays its fee from the vault.
pub const FEE_AUTO: u8 = 0;
pub const FEE_SPONSORED: u8 = 1;
pub const FEE_VAULT: u8 = 2;

/// Shortest allowed recovery timelock. Short on localnet so tests and demos can run.
#[cfg(feature = "mainnet")]
pub const MIN_TIMELOCK_SECS: u32 = 86_400;
#[cfg(all(not(feature = "mainnet"), not(feature = "localnet")))]
pub const MIN_TIMELOCK_SECS: u32 = 600;
#[cfg(all(not(feature = "mainnet"), feature = "localnet"))]
pub const MIN_TIMELOCK_SECS: u32 = 5;
pub const MAX_TIMELOCK_SECS: u32 = 30 * 86_400;

pub const KIND_WEBAUTHN: u8 = 0;
pub const KIND_BROWSER: u8 = 1;

pub const MAX_SIGNERS: usize = 5;
pub const MAX_GUARDIANS: usize = 7;
/// Upper bound on a user-authorized fee reimbursement from the vault to the fee payer.
pub const MAX_VAULT_FEE: u64 = 100_000;
/// Software (browser-key) signers can move at most this many whole tokens per transfer / per day.
pub const BROWSER_TOKEN_PER_TX: u64 = 100;
pub const BROWSER_TOKEN_DAILY: u64 = 200;
/// Software (browser-key) signers can move at most this much SOL per transfer / per day.
pub const BROWSER_SOL_PER_TX: u64 = 500_000_000;
pub const BROWSER_SOL_DAILY: u64 = 1_000_000_000;
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

pub const SECP256R1_PROGRAM_ID: Pubkey = pubkey!("Secp256r1SigVerify1111111111111111111111111");
pub const INSTRUCTIONS_SYSVAR_ID: Pubkey = solana_instructions_sysvar::ID;

#[program]
pub mod klyro {
    use super::*;

    /// Creates a smart account for a P-256 key. The key must sign the creation message,
    /// so nobody can create (and brick) an account for someone else's key.
    pub fn create_account(ctx: Context<CreateAccount>, args: CreateArgs) -> Result<()> {
        require!(args.kind == KIND_WEBAUTHN || args.kind == KIND_BROWSER, KlyroError::InvalidSignerKind);
        require!(args.pubkey[0] == 2 || args.pubkey[0] == 3, KlyroError::InvalidPublicKey);
        require!(hash(&args.pubkey).to_bytes() == args.seed_hash, KlyroError::SeedMismatch);
        args.policy.validate()?;
        let now = Clock::get()?.unix_timestamp;
        require!(now <= args.expires_at, KlyroError::Expired);

        let account_key = ctx.accounts.smart_account.key();
        let mut msg = header(OP_CREATE, &account_key, &args.pubkey, 0, args.expires_at, 0);
        msg.push(args.kind);
        msg.extend_from_slice(&args.server_nonce);
        args.policy.write(&mut msg);
        let rp_id_hash = verify_webauthn(&ctx.accounts.instructions, &args.pubkey, None, &args.proof, &msg)?;

        let a = &mut ctx.accounts.smart_account;
        a.version = 1;
        a.bump = ctx.bumps.smart_account;
        a.vault_bump = ctx.bumps.vault;
        a.seed_hash = args.seed_hash;
        a.nonce = 0;
        a.signers = vec![SignerEntry { pubkey: args.pubkey, kind: args.kind, rp_id_hash, added_at: now }];
        a.policy = args.policy;
        a.spend_day = now.div_euclid(86_400);
        a.sol_spent = 0;
        a.token_spent = 0;
        a.guardians = vec![];
        a.recovery_threshold = 0;
        a.recovery_timelock_secs = 0;
        a.recovery_epoch = 0;
        a.created_at = now;
        a.last_active_at = now;
        a.fee_mode = FEE_AUTO;
        a.session_epoch = 0;
        a.reserved = [0; 55];
        Ok(())
    }

    /// Sends SOL from the vault to `recipient`, within the spending policy.
    pub fn transfer_sol(ctx: Context<TransferSol>, auth: Auth, recipient: Pubkey, lamports: u64) -> Result<()> {
        require!(lamports > 0, KlyroError::InvalidAmount);
        let account_key = ctx.accounts.smart_account.key();
        require!(recipient != account_key && recipient != ctx.accounts.vault.key(), KlyroError::RecipientMismatch);
        let mut payload = Vec::with_capacity(40);
        payload.extend_from_slice(recipient.as_ref());
        payload.extend_from_slice(&lamports.to_le_bytes());

        let a = &mut ctx.accounts.smart_account;
        let signer = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_TRANSFER_SOL, &payload)?;
        let now = Clock::get()?.unix_timestamp;
        a.roll_day(now);
        let (mut per_tx, mut daily) = (a.policy.sol_per_tx, a.policy.sol_daily);
        if signer.kind == KIND_BROWSER {
            per_tx = per_tx.min(BROWSER_SOL_PER_TX);
            daily = daily.min(BROWSER_SOL_DAILY);
        }
        let total = lamports.checked_add(auth.vault_fee).ok_or(KlyroError::Overflow)?;
        require!(lamports <= per_tx, KlyroError::PerTxLimit);
        let spent = a.sol_spent.checked_add(total).ok_or(KlyroError::Overflow)?;
        require!(spent <= daily, KlyroError::DailyLimit);
        a.sol_spent = spent;

        let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[a.vault_bump]];
        vault_transfer(&ctx.accounts.vault, &ctx.accounts.recipient_account.to_account_info(), lamports, seeds)?;
        if auth.vault_fee > 0 {
            vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)?;
        }
        Ok(())
    }

    /// Sends the policy token (USDC) from the vault's token account to a token account owned by `recipient`.
    pub fn transfer_token(ctx: Context<TransferToken>, auth: Auth, recipient: Pubkey, amount: u64) -> Result<()> {
        require!(amount > 0, KlyroError::InvalidAmount);
        let account_key = ctx.accounts.smart_account.key();
        let vault_key = ctx.accounts.vault.key();
        require!(recipient != account_key && recipient != vault_key, KlyroError::RecipientMismatch);
        let mint_key = ctx.accounts.mint.key();
        let decimals = ctx.accounts.mint.decimals;
        let mut payload = Vec::with_capacity(112);
        payload.extend_from_slice(ctx.accounts.token_program.key().as_ref());
        payload.extend_from_slice(mint_key.as_ref());
        payload.extend_from_slice(recipient.as_ref());
        payload.extend_from_slice(&amount.to_le_bytes());
        payload.push(decimals);

        let a = &mut ctx.accounts.smart_account;
        let signer = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_TRANSFER_TOKEN, &payload)?;
        require_keys_eq!(mint_key, a.policy.token_mint, KlyroError::UnsupportedMint);
        let now = Clock::get()?.unix_timestamp;
        a.roll_day(now);
        let (mut per_tx, mut daily) = (a.policy.token_per_tx, a.policy.token_daily);
        if signer.kind == KIND_BROWSER {
            let unit = 10u64.checked_pow(decimals as u32).ok_or(KlyroError::Overflow)?;
            per_tx = per_tx.min(BROWSER_TOKEN_PER_TX.saturating_mul(unit));
            daily = daily.min(BROWSER_TOKEN_DAILY.saturating_mul(unit));
        }
        require!(amount <= per_tx, KlyroError::PerTxLimit);
        let spent = a.token_spent.checked_add(amount).ok_or(KlyroError::Overflow)?;
        require!(spent <= daily, KlyroError::DailyLimit);
        a.token_spent = spent;
        if auth.vault_fee > 0 {
            let s = a.sol_spent.checked_add(auth.vault_fee).ok_or(KlyroError::Overflow)?;
            require!(s <= a.policy.sol_daily, KlyroError::DailyLimit);
            a.sol_spent = s;
        }

        let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[a.vault_bump]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.source.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            decimals,
        )?;
        if auth.vault_fee > 0 {
            vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)?;
        }
        Ok(())
    }

    pub fn add_signer(ctx: Context<Manage>, auth: Auth, pubkey: [u8; 33], kind: u8, rp_id_hash: [u8; 32]) -> Result<()> {
        require!(kind == KIND_WEBAUTHN || kind == KIND_BROWSER, KlyroError::InvalidSignerKind);
        require!(pubkey[0] == 2 || pubkey[0] == 3, KlyroError::InvalidPublicKey);
        let mut payload = Vec::with_capacity(66);
        payload.extend_from_slice(&pubkey);
        payload.push(kind);
        payload.extend_from_slice(&rp_id_hash);
        let account_key = ctx.accounts.smart_account.key();
        let a = &mut ctx.accounts.smart_account;
        let by = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_ADD_SIGNER, &payload)?;
        require!(by.kind == KIND_WEBAUTHN, KlyroError::RestrictedSigner);
        require!(!a.signers.iter().any(|s| s.pubkey == pubkey), KlyroError::SignerExists);
        require!(a.signers.len() < MAX_SIGNERS, KlyroError::TooManySigners);
        let now = Clock::get()?.unix_timestamp;
        a.signers.push(SignerEntry { pubkey, kind, rp_id_hash, added_at: now });
        manage_fee(&ctx, &auth)
    }

    pub fn remove_signer(ctx: Context<Manage>, auth: Auth, pubkey: [u8; 33]) -> Result<()> {
        let account_key = ctx.accounts.smart_account.key();
        let a = &mut ctx.accounts.smart_account;
        let by = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_REMOVE_SIGNER, &pubkey)?;
        require!(by.kind == KIND_WEBAUTHN, KlyroError::RestrictedSigner);
        let i = a.signers.iter().position(|s| s.pubkey == pubkey).ok_or(KlyroError::UnknownSigner)?;
        require!(a.signers.len() > 1, KlyroError::LastSigner);
        a.signers.remove(i);
        manage_fee(&ctx, &auth)
    }

    pub fn set_policy(ctx: Context<Manage>, auth: Auth, policy: Policy) -> Result<()> {
        policy.validate()?;
        let mut payload = Vec::with_capacity(64);
        policy.write(&mut payload);
        let account_key = ctx.accounts.smart_account.key();
        let a = &mut ctx.accounts.smart_account;
        let by = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_SET_POLICY, &payload)?;
        require!(by.kind == KIND_WEBAUTHN, KlyroError::RestrictedSigner);
        a.policy = policy;
        manage_fee(&ctx, &auth)
    }

    /// Sets the guardians, approval threshold and timelock. Starts a new recovery epoch, which
    /// invalidates every pending recovery request and approval. Full (passkey) signers only.
    pub fn set_recovery(ctx: Context<Manage>, auth: Auth, guardians: Vec<Pubkey>, threshold: u8, timelock_secs: u32) -> Result<()> {
        let account_key = ctx.accounts.smart_account.key();
        let vault_key = ctx.accounts.vault.key();
        require!(guardians.len() <= MAX_GUARDIANS, KlyroError::InvalidRecoveryConfig);
        for (i, g) in guardians.iter().enumerate() {
            require!(!guardians[..i].contains(g), KlyroError::InvalidRecoveryConfig);
            require!(*g != account_key && *g != vault_key && *g != Pubkey::default(), KlyroError::InvalidRecoveryConfig);
        }
        if guardians.is_empty() {
            require!(threshold == 0, KlyroError::InvalidRecoveryConfig);
        } else {
            require!(threshold >= 1 && threshold as usize <= guardians.len(), KlyroError::InvalidRecoveryConfig);
        }
        require!((MIN_TIMELOCK_SECS..=MAX_TIMELOCK_SECS).contains(&timelock_secs), KlyroError::InvalidRecoveryConfig);
        let mut payload = Vec::with_capacity(6 + guardians.len() * 32);
        payload.push(guardians.len() as u8);
        for g in &guardians {
            payload.extend_from_slice(g.as_ref());
        }
        payload.push(threshold);
        payload.extend_from_slice(&timelock_secs.to_le_bytes());
        let a = &mut ctx.accounts.smart_account;
        let by = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_SET_RECOVERY, &payload)?;
        require!(by.kind == KIND_WEBAUTHN, KlyroError::RestrictedSigner);
        a.guardians = guardians;
        a.recovery_threshold = threshold;
        a.recovery_timelock_secs = timelock_secs;
        a.recovery_epoch = a.recovery_epoch.checked_add(1).ok_or(KlyroError::Overflow)?;
        manage_fee(&ctx, &auth)
    }

    /// Opens a recovery request for a new signer. Permissionless, but the NEW key must sign
    /// the request (proof of possession). It grants nothing until guardians approve and the
    /// timelock passes.
    pub fn initiate_recovery(ctx: Context<InitiateRecovery>, args: InitRecoveryArgs) -> Result<()> {
        require!(args.kind == KIND_WEBAUTHN || args.kind == KIND_BROWSER, KlyroError::InvalidSignerKind);
        require!(args.new_pubkey[0] == 2 || args.new_pubkey[0] == 3, KlyroError::InvalidPublicKey);
        require!(hash(&args.new_pubkey).to_bytes() == args.new_key_hash, KlyroError::SeedMismatch);
        let now = Clock::get()?.unix_timestamp;
        require!(now <= args.expires_at, KlyroError::Expired);
        let a = &ctx.accounts.smart_account;
        require!(!a.guardians.is_empty() && a.recovery_threshold > 0, KlyroError::NoGuardians);
        require!(!a.signers.iter().any(|s| s.pubkey == args.new_pubkey), KlyroError::SignerExists);
        let account_key = a.key();
        let mut msg = header(OP_INIT_RECOVERY, &account_key, &args.new_pubkey, a.recovery_epoch as u64, args.expires_at, 0);
        msg.push(args.kind);
        let rp_id_hash = verify_webauthn(&ctx.accounts.instructions, &args.new_pubkey, None, &args.proof, &msg)?;
        let epoch = a.recovery_epoch;
        let r = &mut ctx.accounts.recovery;
        r.smart_account = account_key;
        r.new_pubkey = args.new_pubkey;
        r.new_key_hash = args.new_key_hash;
        r.kind = args.kind;
        r.rp_id_hash = rp_id_hash;
        r.epoch = epoch;
        r.approvals = 0;
        r.threshold_met_at = 0;
        r.executable_at = 0;
        r.created_at = now;
        r.rent_payer = ctx.accounts.payer.key();
        r.bump = ctx.bumps.recovery;
        Ok(())
    }

    /// Records one guardian's Ed25519 approval (verified by the Ed25519 precompile instruction
    /// immediately before). When the threshold is reached the timelock starts.
    pub fn approve_recovery(ctx: Context<ApproveRecovery>, guardian_index: u8) -> Result<()> {
        let a = &ctx.accounts.smart_account;
        let account_key = a.key();
        let r = &mut ctx.accounts.recovery;
        require!(r.epoch == a.recovery_epoch, KlyroError::StaleRecovery);
        let guardian = *a.guardians.get(guardian_index as usize).ok_or(KlyroError::UnknownGuardian)?;
        let bit = 1u8 << guardian_index;
        require!(r.approvals & bit == 0, KlyroError::DuplicateApproval);
        let msg = approval_message(&account_key, r);
        verify_ed25519(&ctx.accounts.instructions, &guardian, &msg)?;
        r.approvals |= bit;
        if r.threshold_met_at == 0 && r.approvals.count_ones() >= a.recovery_threshold as u32 {
            let now = Clock::get()?.unix_timestamp;
            r.threshold_met_at = now;
            r.executable_at = now.checked_add(a.recovery_timelock_secs as i64).ok_or(KlyroError::Overflow)?;
        }
        Ok(())
    }

    /// Cancels a pending recovery. Any current signer may cancel (with its passkey).
    pub fn cancel_recovery(ctx: Context<CancelRecovery>, auth: Auth) -> Result<()> {
        let account_key = ctx.accounts.smart_account.key();
        let r = &ctx.accounts.recovery;
        let mut payload = Vec::with_capacity(37);
        payload.extend_from_slice(&r.new_pubkey);
        payload.extend_from_slice(&r.epoch.to_le_bytes());
        let a = &mut ctx.accounts.smart_account;
        authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_CANCEL_RECOVERY, &payload)?;
        if auth.vault_fee > 0 {
            let bump = a.vault_bump;
            let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[bump]];
            vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)?;
        }
        Ok(())
    }

    /// Rotates the account to the recovered signer once the threshold is met and the timelock
    /// has passed. Permissionless: the guardians' approvals and the timelock are the authority.
    /// Every previous signer is removed. Policy and guardians are unchanged.
    pub fn execute_recovery(ctx: Context<ExecuteRecovery>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let r = &ctx.accounts.recovery;
        let a = &mut ctx.accounts.smart_account;
        require!(r.epoch == a.recovery_epoch, KlyroError::StaleRecovery);
        require!(a.recovery_threshold > 0 && r.approvals.count_ones() >= a.recovery_threshold as u32 && r.threshold_met_at > 0, KlyroError::ThresholdNotMet);
        require!(now >= r.executable_at, KlyroError::TimelockActive);
        a.signers = vec![SignerEntry { pubkey: r.new_pubkey, kind: r.kind, rp_id_hash: r.rp_id_hash, added_at: now }];
        a.recovery_epoch = a.recovery_epoch.checked_add(1).ok_or(KlyroError::Overflow)?;
        // Session keys made by the lost signer stop working.
        a.session_epoch = a.session_epoch.checked_add(1).ok_or(KlyroError::Overflow)?;
        a.last_active_at = now;
        Ok(())
    }

    /// Chooses who pays network fees (FEE_AUTO, FEE_SPONSORED or FEE_VAULT). Any signer may set it:
    /// a vault fee is still bounded by MAX_VAULT_FEE, signed by the user, and counted against the daily SOL limit.
    pub fn set_fee_mode(ctx: Context<Manage>, auth: Auth, mode: u8) -> Result<()> {
        require!(mode <= FEE_VAULT, KlyroError::InvalidFeeMode);
        let account_key = ctx.accounts.smart_account.key();
        let a = &mut ctx.accounts.smart_account;
        authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_SET_FEE_MODE, &[mode])?;
        a.fee_mode = mode;
        manage_fee(&ctx, &auth)
    }

    /// Gives an app an Ed25519 session key that can move SOL and the policy token without a
    /// passkey prompt, up to its own limits, until it expires, optionally to one recipient only.
    /// Session spending also counts against the account's daily limits.
    pub fn create_session(ctx: Context<CreateSession>, auth: Auth, session_key: Pubkey, args: SessionArgs) -> Result<()> {
        let account_key = ctx.accounts.smart_account.key();
        let vault_key = ctx.accounts.vault.key();
        let now = Clock::get()?.unix_timestamp;
        require!(session_key != Pubkey::default() && session_key != account_key && session_key != vault_key, KlyroError::InvalidSession);
        require!(args.expires_at > now && args.expires_at <= now.saturating_add(MAX_SESSION_SECS), KlyroError::InvalidSession);
        require!(args.sol_limit > 0 || args.token_limit > 0, KlyroError::InvalidSession);
        require!(args.recipient != account_key && args.recipient != vault_key, KlyroError::InvalidSession);
        let mut payload = Vec::with_capacity(88);
        payload.extend_from_slice(session_key.as_ref());
        args.write(&mut payload);

        let a = &mut ctx.accounts.smart_account;
        let by = authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_CREATE_SESSION, &payload)?;
        let epoch = a.session_epoch;
        let vault_bump = a.vault_bump;
        let s = &mut ctx.accounts.session;
        s.smart_account = account_key;
        s.key = session_key;
        s.epoch = epoch;
        s.creator_kind = by.kind;
        s.recipient = args.recipient;
        s.sol_limit = args.sol_limit;
        s.sol_spent = 0;
        s.token_limit = args.token_limit;
        s.token_spent = 0;
        s.expires_at = args.expires_at;
        s.created_at = now;
        s.rent_payer = ctx.accounts.payer.key();
        s.bump = ctx.bumps.session;
        if auth.vault_fee > 0 {
            let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[vault_bump]];
            vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)?;
        }
        Ok(())
    }

    /// Revokes a session key and refunds its rent. Any current signer may revoke.
    pub fn revoke_session(ctx: Context<RevokeSession>, auth: Auth) -> Result<()> {
        let account_key = ctx.accounts.smart_account.key();
        let session_key = ctx.accounts.session.key;
        let a = &mut ctx.accounts.smart_account;
        authorize(a, &account_key, &ctx.accounts.instructions, &auth, OP_REVOKE_SESSION, session_key.as_ref())?;
        if auth.vault_fee > 0 {
            let bump = a.vault_bump;
            let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[bump]];
            vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)?;
        }
        Ok(())
    }

    /// Closes a session that has expired or was voided by recovery, refunding rent. Permissionless.
    pub fn close_session(ctx: Context<CloseSession>) -> Result<()> {
        let s = &ctx.accounts.session;
        let now = Clock::get()?.unix_timestamp;
        require!(now >= s.expires_at || s.epoch != ctx.accounts.smart_account.session_epoch, KlyroError::SessionActive);
        Ok(())
    }

    /// Sends SOL from the vault, signed by a session key instead of a passkey.
    pub fn session_transfer_sol(ctx: Context<SessionTransferSol>, recipient: Pubkey, lamports: u64) -> Result<()> {
        require!(lamports > 0, KlyroError::InvalidAmount);
        let account_key = ctx.accounts.smart_account.key();
        require!(recipient != account_key && recipient != ctx.accounts.vault.key(), KlyroError::RecipientMismatch);
        let now = Clock::get()?.unix_timestamp;
        let a = &mut ctx.accounts.smart_account;
        let s = &mut ctx.accounts.session;
        s.check(a, &recipient, now)?;
        s.sol_spent = s.sol_spent.checked_add(lamports).ok_or(KlyroError::Overflow)?;
        require!(s.sol_spent <= s.sol_limit, KlyroError::SessionLimit);
        a.roll_day(now);
        let (mut per_tx, mut daily) = (a.policy.sol_per_tx, a.policy.sol_daily);
        if s.creator_kind == KIND_BROWSER {
            per_tx = per_tx.min(BROWSER_SOL_PER_TX);
            daily = daily.min(BROWSER_SOL_DAILY);
        }
        require!(lamports <= per_tx, KlyroError::PerTxLimit);
        a.sol_spent = a.sol_spent.checked_add(lamports).ok_or(KlyroError::Overflow)?;
        require!(a.sol_spent <= daily, KlyroError::DailyLimit);
        a.last_active_at = now;
        let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[a.vault_bump]];
        vault_transfer(&ctx.accounts.vault, &ctx.accounts.recipient_account.to_account_info(), lamports, seeds)
    }

    /// Sends the policy token from the vault, signed by a session key instead of a passkey.
    pub fn session_transfer_token(ctx: Context<SessionTransferToken>, recipient: Pubkey, amount: u64) -> Result<()> {
        require!(amount > 0, KlyroError::InvalidAmount);
        let account_key = ctx.accounts.smart_account.key();
        require!(recipient != account_key && recipient != ctx.accounts.vault.key(), KlyroError::RecipientMismatch);
        let decimals = ctx.accounts.mint.decimals;
        let now = Clock::get()?.unix_timestamp;
        let a = &mut ctx.accounts.smart_account;
        require_keys_eq!(ctx.accounts.mint.key(), a.policy.token_mint, KlyroError::UnsupportedMint);
        let s = &mut ctx.accounts.session;
        s.check(a, &recipient, now)?;
        s.token_spent = s.token_spent.checked_add(amount).ok_or(KlyroError::Overflow)?;
        require!(s.token_spent <= s.token_limit, KlyroError::SessionLimit);
        a.roll_day(now);
        let (mut per_tx, mut daily) = (a.policy.token_per_tx, a.policy.token_daily);
        if s.creator_kind == KIND_BROWSER {
            let unit = 10u64.checked_pow(decimals as u32).ok_or(KlyroError::Overflow)?;
            per_tx = per_tx.min(BROWSER_TOKEN_PER_TX.saturating_mul(unit));
            daily = daily.min(BROWSER_TOKEN_DAILY.saturating_mul(unit));
        }
        require!(amount <= per_tx, KlyroError::PerTxLimit);
        a.token_spent = a.token_spent.checked_add(amount).ok_or(KlyroError::Overflow)?;
        require!(a.token_spent <= daily, KlyroError::DailyLimit);
        a.last_active_at = now;
        let seeds: &[&[u8]] = &[VAULT_SEED, account_key.as_ref(), &[a.vault_bump]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.source.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
            decimals,
        )
    }
}

/* ------------------------------------------------------------------ state */

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct Policy {
    pub sol_per_tx: u64,
    pub sol_daily: u64,
    pub token_mint: Pubkey,
    pub token_per_tx: u64,
    pub token_daily: u64,
}

impl Policy {
    fn validate(&self) -> Result<()> {
        require!(self.sol_per_tx <= self.sol_daily && self.token_per_tx <= self.token_daily, KlyroError::InvalidPolicy);
        Ok(())
    }
    fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.sol_per_tx.to_le_bytes());
        out.extend_from_slice(&self.sol_daily.to_le_bytes());
        out.extend_from_slice(self.token_mint.as_ref());
        out.extend_from_slice(&self.token_per_tx.to_le_bytes());
        out.extend_from_slice(&self.token_daily.to_le_bytes());
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub struct SignerEntry {
    pub pubkey: [u8; 33],
    pub kind: u8,
    pub rp_id_hash: [u8; 32],
    pub added_at: i64,
}

#[account]
#[derive(InitSpace)]
pub struct SmartAccount {
    pub version: u8,
    pub bump: u8,
    pub vault_bump: u8,
    /// sha256 of the creating key: the PDA seed. Never changes, even after signer rotation.
    pub seed_hash: [u8; 32],
    /// Next action nonce. Every authorized action must carry exactly this value.
    pub nonce: u64,
    #[max_len(5)]
    pub signers: Vec<SignerEntry>,
    pub policy: Policy,
    pub spend_day: i64,
    pub sol_spent: u64,
    pub token_spent: u64,
    /// Reserved for guardian recovery (Part 2). Not used by any instruction yet.
    #[max_len(7)]
    pub guardians: Vec<Pubkey>,
    pub recovery_threshold: u8,
    pub recovery_timelock_secs: u32,
    /// Bumped by set_recovery and execute_recovery. Requests and approvals from an older epoch are void.
    pub recovery_epoch: u32,
    pub created_at: i64,
    pub last_active_at: i64,
    /// FEE_AUTO, FEE_SPONSORED or FEE_VAULT. Taken from the reserved bytes, so the layout size is unchanged.
    pub fee_mode: u8,
    /// Bumped by recovery. Session keys from an older epoch are void.
    pub session_epoch: u32,
    pub reserved: [u8; 55],
}

#[account]
#[derive(InitSpace)]
pub struct Session {
    pub smart_account: Pubkey,
    /// The app's Ed25519 key. It signs session transfers as a transaction signer.
    pub key: Pubkey,
    pub epoch: u32,
    /// Kind of the signer that created it; browser-key caps carry over to the session.
    pub creator_kind: u8,
    /// Only recipient allowed, or the default key for any recipient.
    pub recipient: Pubkey,
    pub sol_limit: u64,
    pub sol_spent: u64,
    pub token_limit: u64,
    pub token_spent: u64,
    pub expires_at: i64,
    pub created_at: i64,
    /// Who paid rent; refunded when the session closes.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

impl Session {
    fn check(&self, a: &SmartAccount, recipient: &Pubkey, now: i64) -> Result<()> {
        require!(self.epoch == a.session_epoch, KlyroError::SessionRevoked);
        require!(now < self.expires_at, KlyroError::SessionExpired);
        require!(self.recipient == Pubkey::default() || self.recipient == *recipient, KlyroError::RecipientMismatch);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct RecoveryRequest {
    pub smart_account: Pubkey,
    pub new_pubkey: [u8; 33],
    pub new_key_hash: [u8; 32],
    pub kind: u8,
    pub rp_id_hash: [u8; 32],
    pub epoch: u32,
    /// Bit i set = guardian i approved.
    pub approvals: u8,
    pub threshold_met_at: i64,
    pub executable_at: i64,
    pub created_at: i64,
    /// Who paid rent; refunded when the request closes.
    pub rent_payer: Pubkey,
    pub bump: u8,
}

impl SmartAccount {
    fn roll_day(&mut self, now: i64) {
        let day = now.div_euclid(86_400);
        if day != self.spend_day {
            self.spend_day = day;
            self.sol_spent = 0;
            self.token_spent = 0;
        }
    }
}

/* ------------------------------------------------------------------ args */

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct WebAuthnProof {
    pub authenticator_data: Vec<u8>,
    pub client_data_json: Vec<u8>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct Auth {
    /// Index into `smart_account.signers`. The signer's full key is inside the signed message.
    pub signer_index: u8,
    pub nonce: u64,
    pub expires_at: i64,
    /// Lamports the vault pays the fee payer. 0 when a sponsor pays. Signed by the user.
    pub vault_fee: u64,
    pub proof: WebAuthnProof,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitRecoveryArgs {
    pub new_pubkey: [u8; 33],
    pub new_key_hash: [u8; 32],
    pub kind: u8,
    pub expires_at: i64,
    pub proof: WebAuthnProof,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct SessionArgs {
    pub expires_at: i64,
    pub sol_limit: u64,
    pub token_limit: u64,
    /// Pubkey::default() allows any recipient.
    pub recipient: Pubkey,
}

impl SessionArgs {
    fn write(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.expires_at.to_le_bytes());
        out.extend_from_slice(&self.sol_limit.to_le_bytes());
        out.extend_from_slice(&self.token_limit.to_le_bytes());
        out.extend_from_slice(self.recipient.as_ref());
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateArgs {
    pub pubkey: [u8; 33],
    pub seed_hash: [u8; 32],
    pub kind: u8,
    pub policy: Policy,
    /// Server challenge nonce, so the backend can bind registration to a fresh challenge.
    pub server_nonce: [u8; 32],
    pub expires_at: i64,
    pub proof: WebAuthnProof,
}

/* ------------------------------------------------------------------ accounts */

#[derive(Accounts)]
#[instruction(args: CreateArgs)]
pub struct CreateAccount<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init,
        payer = payer,
        space = 8 + SmartAccount::INIT_SPACE,
        seeds = [SMART_ACCOUNT_SEED, args.seed_hash.as_ref()],
        bump
    )]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(seeds = [VAULT_SEED, smart_account.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(auth: Auth, recipient: Pubkey)]
pub struct TransferSol<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: must equal the signed recipient.
    #[account(mut, address = recipient @ KlyroError::RecipientMismatch)]
    pub recipient_account: UncheckedAccount<'info>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(auth: Auth, recipient: Pubkey)]
pub struct TransferToken<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = vault, token::token_program = token_program)]
    pub source: InterfaceAccount<'info, TokenAccount>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
        constraint = destination.owner == recipient @ KlyroError::RecipientMismatch,
        constraint = destination.key() != source.key() @ KlyroError::RecipientMismatch
    )]
    pub destination: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Manage<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(args: InitRecoveryArgs)]
pub struct InitiateRecovery<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(
        init,
        payer = payer,
        space = 8 + RecoveryRequest::INIT_SPACE,
        seeds = [RECOVERY_SEED, smart_account.key().as_ref(), args.new_key_hash.as_ref()],
        bump
    )]
    pub recovery: Account<'info, RecoveryRequest>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ApproveRecovery<'info> {
    #[account(seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [RECOVERY_SEED, smart_account.key().as_ref(), recovery.new_key_hash.as_ref()], bump = recovery.bump)]
    pub recovery: Account<'info, RecoveryRequest>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct CancelRecovery<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, close = rent_payer, seeds = [RECOVERY_SEED, smart_account.key().as_ref(), recovery.new_key_hash.as_ref()], bump = recovery.bump)]
    pub recovery: Account<'info, RecoveryRequest>,
    /// CHECK: must be the account that paid the request's rent.
    #[account(mut, address = recovery.rent_payer @ KlyroError::RecoveryMismatch)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteRecovery<'info> {
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, close = rent_payer, seeds = [RECOVERY_SEED, smart_account.key().as_ref(), recovery.new_key_hash.as_ref()], bump = recovery.bump)]
    pub recovery: Account<'info, RecoveryRequest>,
    /// CHECK: must be the account that paid the request's rent.
    #[account(mut, address = recovery.rent_payer @ KlyroError::RecoveryMismatch)]
    pub rent_payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(auth: Auth, session_key: Pubkey)]
pub struct CreateSession<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(
        init,
        payer = payer,
        space = 8 + Session::INIT_SPACE,
        seeds = [SESSION_SEED, smart_account.key().as_ref(), session_key.as_ref()],
        bump
    )]
    pub session: Account<'info, Session>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RevokeSession<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, close = rent_payer, seeds = [SESSION_SEED, smart_account.key().as_ref(), session.key.as_ref()], bump = session.bump)]
    pub session: Account<'info, Session>,
    /// CHECK: must be the account that paid the session's rent.
    #[account(mut, address = session.rent_payer @ KlyroError::SessionMismatch)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: address-constrained to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseSession<'info> {
    #[account(seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, close = rent_payer, seeds = [SESSION_SEED, smart_account.key().as_ref(), session.key.as_ref()], bump = session.bump)]
    pub session: Account<'info, Session>,
    /// CHECK: must be the account that paid the session's rent.
    #[account(mut, address = session.rent_payer @ KlyroError::SessionMismatch)]
    pub rent_payer: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(recipient: Pubkey)]
pub struct SessionTransferSol<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub session_key: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [SESSION_SEED, smart_account.key().as_ref(), session_key.key().as_ref()], bump = session.bump)]
    pub session: Account<'info, Session>,
    #[account(mut, seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: must equal `recipient`.
    #[account(mut, address = recipient @ KlyroError::RecipientMismatch)]
    pub recipient_account: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(recipient: Pubkey)]
pub struct SessionTransferToken<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub session_key: Signer<'info>,
    #[account(mut, seeds = [SMART_ACCOUNT_SEED, smart_account.seed_hash.as_ref()], bump = smart_account.bump)]
    pub smart_account: Account<'info, SmartAccount>,
    #[account(mut, seeds = [SESSION_SEED, smart_account.key().as_ref(), session_key.key().as_ref()], bump = session.bump)]
    pub session: Account<'info, Session>,
    #[account(seeds = [VAULT_SEED, smart_account.key().as_ref()], bump = smart_account.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, token::mint = mint, token::authority = vault, token::token_program = token_program)]
    pub source: InterfaceAccount<'info, TokenAccount>,
    #[account(mint::token_program = token_program)]
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
        constraint = destination.owner == recipient @ KlyroError::RecipientMismatch,
        constraint = destination.key() != source.key() @ KlyroError::RecipientMismatch
    )]
    pub destination: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
}

/* ------------------------------------------------------------------ authorization */

fn header(op: u8, account: &Pubkey, signer: &[u8; 33], nonce: u64, expires_at: i64, vault_fee: u64) -> Vec<u8> {
    let mut m = Vec::with_capacity(256);
    m.extend_from_slice(DOMAIN);
    m.push(op);
    m.push(CHAIN_ID);
    m.extend_from_slice(crate::ID.as_ref());
    m.extend_from_slice(account.as_ref());
    m.extend_from_slice(signer);
    m.extend_from_slice(&nonce.to_le_bytes());
    m.extend_from_slice(&expires_at.to_le_bytes());
    m.extend_from_slice(&vault_fee.to_le_bytes());
    m
}

/// Checks expiry, nonce, fee bound and the passkey signature, then consumes the nonce.
fn authorize(a: &mut SmartAccount, account_key: &Pubkey, ix_sysvar: &AccountInfo, auth: &Auth, op: u8, payload: &[u8]) -> Result<SignerEntry> {
    let now = Clock::get()?.unix_timestamp;
    require!(now <= auth.expires_at, KlyroError::Expired);
    require!(auth.nonce == a.nonce, KlyroError::BadNonce);
    require!(auth.vault_fee <= MAX_VAULT_FEE, KlyroError::FeeTooHigh);
    // Safety actions skip the fee mode, so a fee setting can never lock the owner out of them.
    if !matches!(op, OP_CANCEL_RECOVERY | OP_REVOKE_SESSION | OP_SET_FEE_MODE) {
        match a.fee_mode {
            FEE_SPONSORED => require!(auth.vault_fee == 0, KlyroError::FeeModeMismatch),
            FEE_VAULT => require!(auth.vault_fee > 0, KlyroError::FeeModeMismatch),
            _ => {}
        }
    }
    let signer =*a.signers.get(auth.signer_index as usize).ok_or(KlyroError::UnknownSigner)?;
    let mut msg = header(op, account_key, &signer.pubkey, auth.nonce, auth.expires_at, auth.vault_fee);
    msg.extend_from_slice(payload);
    verify_webauthn(ix_sysvar, &signer.pubkey, Some(&signer.rp_id_hash), &auth.proof, &msg)?;
    a.nonce = a.nonce.checked_add(1).ok_or(KlyroError::Overflow)?;
    a.last_active_at = now;
    Ok(signer)
}

/// Verifies a WebAuthn assertion over `message` against the secp256r1 precompile
/// instruction placed immediately before this one. Returns the rpIdHash.
fn verify_webauthn(ix_sysvar: &AccountInfo, pubkey: &[u8; 33], rp_id_hash: Option<&[u8; 32]>, proof: &WebAuthnProof, message: &[u8]) -> Result<[u8; 32]> {
    let current = load_current_index_checked(ix_sysvar)? as usize;
    // Top-level only: a CPI caller could otherwise wrap us in its own instruction.
    let me = load_instruction_at_checked(current, ix_sysvar)?;
    require_keys_eq!(me.program_id, crate::ID, KlyroError::CpiNotAllowed);
    require!(current >= 1, KlyroError::MissingPrecompile);
    let pre = load_instruction_at_checked(current - 1, ix_sysvar)?;
    require_keys_eq!(pre.program_id, SECP256R1_PROGRAM_ID, KlyroError::MissingPrecompile);
    let d = &pre.data;
    require!(d.len() >= 16 && d[0] == 1, KlyroError::BadPrecompile);
    let rd = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]) as usize;
    let (sig_off, sig_ix, pk_off, pk_ix, msg_off, msg_len, msg_ix) = (rd(2), rd(4), rd(6), rd(8), rd(10), rd(12), rd(14));
    // Every offset must point into the precompile instruction itself.
    require!(sig_ix == 0xFFFF && pk_ix == 0xFFFF && msg_ix == 0xFFFF, KlyroError::BadPrecompile);
    let pk = d.get(pk_off..pk_off + 33).ok_or(KlyroError::BadPrecompile)?;
    require!(pk == pubkey.as_ref(), KlyroError::SignerMismatch);
    d.get(sig_off..sig_off + 64).ok_or(KlyroError::BadPrecompile)?;
    let signed = d.get(msg_off..msg_off + msg_len).ok_or(KlyroError::BadPrecompile)?;

    let ad = &proof.authenticator_data;
    require!(ad.len() >= 37, KlyroError::BadAuthenticatorData);
    let cd_hash = hash(&proof.client_data_json).to_bytes();
    require!(
        signed.len() == ad.len() + 32 && signed[..ad.len()] == ad[..] && signed[ad.len()..] == cd_hash,
        KlyroError::MessageMismatch
    );
    let flags = ad[32];
    require!(flags & 0x01 != 0 && flags & 0x04 != 0, KlyroError::UserNotVerified);
    let mut rp = [0u8; 32];
    rp.copy_from_slice(&ad[..32]);
    if let Some(expected) = rp_id_hash {
        require!(&rp == expected, KlyroError::RpIdMismatch);
    }

    let cd = &proof.client_data_json;
    require!(contains(cd, br#""type":"webauthn.get""#), KlyroError::BadClientData);
    let challenge = hash(message).to_bytes();
    let mut needle = Vec::with_capacity(57);
    needle.extend_from_slice(br#""challenge":""#);
    b64url(&challenge, &mut needle);
    needle.push(b'"');
    require!(contains(cd, &needle), KlyroError::ChallengeMismatch);
    Ok(rp)
}

/// The exact text a guardian's wallet signs (Ed25519) to approve one recovery request.
pub fn approval_message(account: &Pubkey, r: &RecoveryRequest) -> Vec<u8> {
    let mut m = Vec::with_capacity(320);
    m.extend_from_slice(b"Klyro recovery approval v1\nchain: ");
    m.push(b'0' + CHAIN_ID);
    m.extend_from_slice(b"\nprogram: ");
    hex(crate::ID.as_ref(), &mut m);
    m.extend_from_slice(b"\naccount: ");
    hex(account.as_ref(), &mut m);
    m.extend_from_slice(b"\nnew signer: ");
    hex(&r.new_pubkey, &mut m);
    m.extend_from_slice(b"\nkind: ");
    m.push(b'0' + r.kind);
    m.extend_from_slice(b"\nrp: ");
    hex(&r.rp_id_hash, &mut m);
    m.extend_from_slice(b"\nepoch: ");
    m.extend_from_slice(r.epoch.to_string().as_bytes());
    m
}

fn hex(b: &[u8], out: &mut Vec<u8>) {
    const H: &[u8; 16] = b"0123456789abcdef";
    for x in b {
        out.push(H[(x >> 4) as usize]);
        out.push(H[(x & 15) as usize]);
    }
}

/// Requires an Ed25519 precompile instruction immediately before this one that verified
/// `pubkey` over exactly `message`, with all offsets pointing into itself.
fn verify_ed25519(ix_sysvar: &AccountInfo, pubkey: &Pubkey, message: &[u8]) -> Result<()> {
    let current = load_current_index_checked(ix_sysvar)? as usize;
    let me = load_instruction_at_checked(current, ix_sysvar)?;
    require_keys_eq!(me.program_id, crate::ID, KlyroError::CpiNotAllowed);
    require!(current >= 1, KlyroError::MissingEd25519);
    let pre = load_instruction_at_checked(current - 1, ix_sysvar)?;
    require_keys_eq!(pre.program_id, ED25519_PROGRAM_ID, KlyroError::MissingEd25519);
    let d = &pre.data;
    require!(d.len() >= 16 && d[0] == 1, KlyroError::BadEd25519);
    let rd = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]) as usize;
    let (sig_off, sig_ix, pk_off, pk_ix, msg_off, msg_len, msg_ix) = (rd(2), rd(4), rd(6), rd(8), rd(10), rd(12), rd(14));
    require!(sig_ix == 0xFFFF && pk_ix == 0xFFFF && msg_ix == 0xFFFF, KlyroError::BadEd25519);
    d.get(sig_off..sig_off + 64).ok_or(KlyroError::BadEd25519)?;
    let pk = d.get(pk_off..pk_off + 32).ok_or(KlyroError::BadEd25519)?;
    require!(pk == pubkey.as_ref(), KlyroError::UnknownGuardian);
    let signed = d.get(msg_off..msg_off + msg_len).ok_or(KlyroError::BadEd25519)?;
    require!(signed == message, KlyroError::ApprovalMismatch);
    Ok(())
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

fn b64url(input: &[u8], out: &mut Vec<u8>) {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    for c in input.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        let chars = c.len() + 1;
        for i in 0..chars {
            out.push(T[(n >> (18 - 6 * i) & 63) as usize]);
        }
    }
}

fn vault_transfer<'info>(vault: &SystemAccount<'info>, to: &AccountInfo<'info>, lamports: u64, seeds: &[&[u8]]) -> Result<()> {
    system_program::transfer(
        CpiContext::new_with_signer(system_program::ID, system_program::Transfer { from: vault.to_account_info(), to: to.clone() }, &[seeds]),
        lamports,
    )
}

fn manage_fee(ctx: &Context<Manage>, auth: &Auth) -> Result<()> {
    if auth.vault_fee == 0 {
        return Ok(());
    }
    let key = ctx.accounts.smart_account.key();
    let bump = ctx.accounts.smart_account.vault_bump;
    let seeds: &[&[u8]] = &[VAULT_SEED, key.as_ref(), &[bump]];
    vault_transfer(&ctx.accounts.vault, &ctx.accounts.payer.to_account_info(), auth.vault_fee, seeds)
}

#[error_code]
pub enum KlyroError {
    #[msg("The action has expired")]
    Expired,
    #[msg("Wrong nonce: this action was already used or is out of order")]
    BadNonce,
    #[msg("Vault fee above the program maximum")]
    FeeTooHigh,
    #[msg("Signer is not registered on this account")]
    UnknownSigner,
    #[msg("The secp256r1 verify instruction must come immediately before")]
    MissingPrecompile,
    #[msg("Malformed secp256r1 verify instruction")]
    BadPrecompile,
    #[msg("The precompile verified a different key")]
    SignerMismatch,
    #[msg("Signed bytes do not match authenticatorData and clientDataJSON")]
    MessageMismatch,
    #[msg("authenticatorData is too short")]
    BadAuthenticatorData,
    #[msg("User presence and verification are required")]
    UserNotVerified,
    #[msg("rpIdHash does not match the registered relying party")]
    RpIdMismatch,
    #[msg("clientDataJSON is not a webauthn.get ceremony")]
    BadClientData,
    #[msg("The signed challenge does not match this action")]
    ChallengeMismatch,
    #[msg("Klyro must be called directly, not through CPI")]
    CpiNotAllowed,
    #[msg("Unsupported signer kind")]
    InvalidSignerKind,
    #[msg("Public key must be a compressed P-256 point")]
    InvalidPublicKey,
    #[msg("seed_hash must be sha256 of the public key")]
    SeedMismatch,
    #[msg("Invalid policy: per-transaction limit above daily limit")]
    InvalidPolicy,
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Recipient does not match the signed recipient")]
    RecipientMismatch,
    #[msg("Above the per-transaction limit")]
    PerTxLimit,
    #[msg("Above the daily limit")]
    DailyLimit,
    #[msg("This token is not enabled by the account's policy")]
    UnsupportedMint,
    #[msg("Signer already registered")]
    SignerExists,
    #[msg("Too many signers")]
    TooManySigners,
    #[msg("Cannot remove the last signer")]
    LastSigner,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("A browser-key signer cannot change signers, limits or guardians")]
    RestrictedSigner,
    #[msg("Invalid guardian set, threshold or timelock")]
    InvalidRecoveryConfig,
    #[msg("This account has no guardians")]
    NoGuardians,
    #[msg("The recovery request belongs to an older guardian configuration")]
    StaleRecovery,
    #[msg("Not a guardian of this account")]
    UnknownGuardian,
    #[msg("This guardian already approved")]
    DuplicateApproval,
    #[msg("The Ed25519 verify instruction must come immediately before")]
    MissingEd25519,
    #[msg("Malformed Ed25519 verify instruction")]
    BadEd25519,
    #[msg("The guardian signed a different approval")]
    ApprovalMismatch,
    #[msg("Not enough guardian approvals")]
    ThresholdNotMet,
    #[msg("The recovery timelock has not passed")]
    TimelockActive,
    #[msg("Recovery request account mismatch")]
    RecoveryMismatch,
    #[msg("Fee mode must be 0 (auto), 1 (sponsored) or 2 (vault)")]
    InvalidFeeMode,
    #[msg("The vault fee does not match the account's fee mode")]
    FeeModeMismatch,
    #[msg("Invalid session: key, expiry (max 30 days), limits or recipient")]
    InvalidSession,
    #[msg("The session key has expired")]
    SessionExpired,
    #[msg("The session key was voided by recovery")]
    SessionRevoked,
    #[msg("Above the session key's limit")]
    SessionLimit,
    #[msg("The session is still active")]
    SessionActive,
    #[msg("Session account mismatch")]
    SessionMismatch,
}
