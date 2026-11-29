import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import {
    CandidePaymaster,
    getSafeMessageEip712Data,
    SAFE_MESSAGE_PRIMARY_TYPE,
    SafeAccountV0_3_0 as SafeAccount,
    SocialRecoveryModule,
    SocialRecoveryModuleGracePeriodSelector,
} from "abstractionkit";
import { RecoveryByServiceGuardian } from "../src/recoveryByServiceGuardian";
import { TypedDataDomain } from 'viem';
import { RecoveryByGuardian } from '../src/recoveryByGuardian';
require('dotenv').config()

jest.setTimeout(300000);

const chainId = BigInt(process.env.CHAIN_ID as string)
const serviceUrl =process.env.RECOVERY_SERVICE_URL as string
const bundlerUrl = process.env.BUNDLER_URL as string
const nodeUrl = process.env.NODE_URL as string
const paymasterUrl = process.env.PAYMASTER_URL as string;
const email = process.env.EMAIL as string;

const recoveryByGuardian = new RecoveryByGuardian(
    serviceUrl,
    chainId,
    SocialRecoveryModuleGracePeriodSelector.After3Minutes
);

const firstOwnerPrivateKey = generatePrivateKey();
const firstOwnerAccount =  privateKeyToAccount(firstOwnerPrivateKey)
const firstOwnerPublicAddress =  firstOwnerAccount.address;

const secondOwnerPrivateKey = generatePrivateKey();
const secondOwnerAccount =  privateKeyToAccount(secondOwnerPrivateKey)
const secondOwnerPublicAddress =  secondOwnerAccount.address;

const newOwnerPrivateKey = generatePrivateKey();
const newOwner =  privateKeyToAccount(newOwnerPrivateKey);
const newOwnerPublicAddress = newOwner.address; 

let smartAccount = SafeAccount.initializeNewAccount(
    [firstOwnerPublicAddress, secondOwnerPublicAddress],
    {threshold:2}
)
const srm = new SocialRecoveryModule(recoveryByGuardian.recoveryModuleAddress)
const recoveryByServiceGuardian = new RecoveryByServiceGuardian(
    serviceUrl, chainId)

beforeAll(async() => {
    const transction1 = srm.createEnableModuleMetaTransaction(
        smartAccount.accountAddress
    );

    let userOperation = await smartAccount.createUserOperation(
        [transction1, /*transction2, transction3 */],
        nodeUrl,
        bundlerUrl,
    )

    const paymaster = new CandidePaymaster(paymasterUrl)

    let { userOperation: paymasterUserOperation } = await paymaster.createSponsorPaymasterUserOperation(
        smartAccount, userOperation, bundlerUrl)
    userOperation = paymasterUserOperation;

    userOperation.signature = smartAccount.signUserOperation(
        userOperation,
        [firstOwnerPrivateKey, secondOwnerPrivateKey],
        chainId,
    )

    const sendUserOperationResponse = await smartAccount.sendUserOperation(
        userOperation, bundlerUrl
    )

    console.log("Useroperation sent. Waiting to be included ......")
    const userOperationReceiptResult = await sendUserOperationResponse.included()
    if (!userOperationReceiptResult || !userOperationReceiptResult.success) {
        throw new Error("Setup UserOperation was not included on-chain")
    }

    console.log("Useroperation receipt received.")
});

let registrationChallengeId: string;
let registrationId: string;
let guardianAddress: string;
let requestId: string;
let submitChallengeId: string;
let recoveryGuardianAddress: string;
let recoveryGuardianSignature: string;

describe('RecoveryByServiceGuardian', () => {
    describe('createRegistrationToEmailRecovery', () => { 
        it('getSubscriptions should return an empty array if there is no subscriptions', async ()=>{
            const siweMessage =
                recoveryByServiceGuardian.getRegistrationsSiweStatementToSign(
                    smartAccount.accountAddress
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            expect(recoveryByServiceGuardian.getRegistrations(
                smartAccount.accountAddress,
                siweMessage,
                signature
            )).resolves.toStrictEqual([]);
        });

        it('should fail if only one owner signed', async () => {
            const siweMessage =
                recoveryByServiceGuardian.createRegistrationToEmailRecoverySiweStatementToSign(
                    smartAccount.accountAddress,
                    email
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                ]
            )
            expect(recoveryByServiceGuardian.createRegistrationToEmailRecovery(
                smartAccount.accountAddress,
                email,
                siweMessage,
                signature
            )).rejects.toThrow("invalid signature");;
        });

        it('should succeed if correct signature', async () => {
            const siweMessage =
                recoveryByServiceGuardian.createRegistrationToEmailRecoverySiweStatementToSign(
                    smartAccount.accountAddress,
                    email
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            registrationChallengeId =
                await recoveryByServiceGuardian.createRegistrationToEmailRecovery(
                    smartAccount.accountAddress,
                    email,
                    siweMessage,
                    signature
                );
        });
    });

    describe('submitRegistrationChallenge', () => { 
        it('should fail to activate if invalid subscriptionId', async ()=>{
            expect(recoveryByServiceGuardian.submitRegistrationChallenge(
                "challengeid", "wrongotp"
            )).rejects.toThrow("challengeId not found");
        });

        it('should fail to activate if invalid otp', async ()=>{
            expect(recoveryByServiceGuardian.submitRegistrationChallenge(
                registrationChallengeId, "wrongotp"
            )).rejects.toThrow("Invalid challenge");
        });

        it('requestGuardianSignatureChallenge should fail if no registration ', async ()=>{
            expect(recoveryByServiceGuardian.requestGuardianSignatureChallenge(
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1
            )).rejects.toThrow("No registrations found for this account on this chainId");
        });

        it('should succeed if correct challengeId and otp', async () => {
            const fetchResponse = await fetch('http://localhost:8025/api/v1/messages')
            const responseJson = await fetchResponse.json();
            const emails = responseJson['messages'];
            const lastEmail = emails[0];
            const regex = /-?\d{6}/gm;
            const otpRes = regex.exec(lastEmail['Snippet'] as string)
            if(otpRes == null){
               return 
            }
            const otp = otpRes[0]

            const registrationResult =
                await recoveryByServiceGuardian.submitRegistrationChallenge(
                    registrationChallengeId, otp
                );
            registrationId = registrationResult.registrationId;
            guardianAddress = registrationResult.guardianAddress;
        });

        it('getRegistrations should return an array with registrations', async ()=>{
            const siweMessage =
                recoveryByServiceGuardian.getRegistrationsSiweStatementToSign(
                    smartAccount.accountAddress
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            const registrations = await recoveryByServiceGuardian.getRegistrations(
                smartAccount.accountAddress,
                siweMessage,
                signature
            );
            expect(registrations[0].id).toBe(registrationId);
            expect(registrations[0].target).toBe(email);
            expect(registrations[0].channel).toBe("email");
        });
    });

    describe('deleteRegistration', () => { 
        it('should fail if only one owner signed', async () => {
            const siweMessage =
                recoveryByServiceGuardian.deleteRegistrationSiweStatementToSign(
                    smartAccount.accountAddress,
                    registrationId
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                ]
            )
            expect(recoveryByServiceGuardian.deleteRegistration(
                registrationId,
                siweMessage,
                signature
            )).rejects.toThrow("invalid signature");;
        });

        it('should succeed if correct signature', async () => {
            const siweMessage =
                recoveryByServiceGuardian.deleteRegistrationSiweStatementToSign(
                    smartAccount.accountAddress,
                    registrationId
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            expect(recoveryByServiceGuardian.deleteRegistration(
                    registrationId,
                    siweMessage,
                    signature
            )).resolves.toBe(true);
        });

        it('getSubscriptions should return an empty array after deletion', async ()=>{
            await new Promise(resolve => setTimeout(resolve, 5*1000)); //5 seconds

            const siweMessage =
                recoveryByServiceGuardian.getRegistrationsSiweStatementToSign(
                    smartAccount.accountAddress
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            expect(recoveryByServiceGuardian.getRegistrations(
                smartAccount.accountAddress,
                siweMessage,
                signature
            )).resolves.toStrictEqual([]);
        });

        it('can create a new registration with the same parameters after deletion', async ()=>{
            const siweMessage =
                recoveryByServiceGuardian.createRegistrationToEmailRecoverySiweStatementToSign(
                    smartAccount.accountAddress,
                    email
                )
            const safeTypedData = getSafeMessageEip712Data(
                smartAccount.accountAddress,
                chainId,
                siweMessage
            )
            const owner1signature = await firstOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const owner2signature = await secondOwnerAccount.signTypedData(
                {
                  domain:safeTypedData.domain as TypedDataDomain,
                  types:safeTypedData.types,
                  primaryType: SAFE_MESSAGE_PRIMARY_TYPE,
                  message: safeTypedData.messageValue            
                }
            );

            const signature = SafeAccount.buildSignaturesFromSingerSignaturePairs(
                [
                    {signer: firstOwnerPublicAddress, signature: owner1signature},
                    {signer: secondOwnerPublicAddress, signature: owner2signature},
                ]
            )
            registrationChallengeId =
                await recoveryByServiceGuardian.createRegistrationToEmailRecovery(
                    smartAccount.accountAddress,
                    email,
                    siweMessage,
                    signature
                );

            
            await new Promise(resolve => setTimeout(resolve, 5*1000)); //5 seconds

            const fetchResponse = await fetch('http://localhost:8025/api/v1/messages')
            const responseJson = await fetchResponse.json();
            const emails = responseJson['messages'];
            const lastEmail = emails[0];
            const regex = /-?\d{6}/gm;
            const otpRes = regex.exec(lastEmail['Snippet'] as string)
            if(otpRes == null){
               return 
            }
            const otp = otpRes[0]

            const registrationResult =
                await recoveryByServiceGuardian.submitRegistrationChallenge(
                    registrationChallengeId, otp
                );
            registrationId = registrationResult.registrationId;
            guardianAddress = registrationResult.guardianAddress;

        });
    });

    describe('requestGuardianSignatureChallenge', () => {
        it("should fail if the service's guardian is not added as a guardian", async ()=>{
            // the Safe has the module enabled but no guardians on it yet: the service's module check answers
            await expect(recoveryByServiceGuardian.requestGuardianSignatureChallenge(
                smartAccount.accountAddress,
                [newOwnerPublicAddress],
                1,
                recoveryByGuardian.recoveryModuleAddress
            )).rejects.toThrow("This account has no guardians on the");
        });

        it("should succeed if the service's guardian is added as a guardian", async ()=>{
            const transction = srm.createAddGuardianWithThresholdMetaTransaction(
                guardianAddress,
                1n //threshold
            );
            let userOperation = await smartAccount.createUserOperation(
                [transction],
                nodeUrl,
                bundlerUrl,
            )

            const paymaster = new CandidePaymaster(paymasterUrl)

            let { userOperation: paymasterUserOperation } = await paymaster.createSponsorPaymasterUserOperation(
                smartAccount, userOperation, bundlerUrl)
            userOperation = paymasterUserOperation;

            userOperation.signature = smartAccount.signUserOperation(
                userOperation,
                [firstOwnerPrivateKey, secondOwnerPrivateKey],
                chainId,
            )

            const sendUserOperationResponse = await smartAccount.sendUserOperation(
                userOperation, bundlerUrl
            )

            console.log("Useroperation sent. Waiting to be included ......")
            const userOperationReceiptResult = await sendUserOperationResponse.included()
            if (!userOperationReceiptResult || !userOperationReceiptResult.success) {
                throw new Error("Setup UserOperation was not included on-chain")
            }

            console.log("Useroperation receipt received.")

            const signatureRequest =
                await recoveryByServiceGuardian.requestGuardianSignatureChallenge(
                    smartAccount.accountAddress,
                    [newOwnerPublicAddress],
                    1,
                    recoveryByGuardian.recoveryModuleAddress
                );
            await new Promise(resolve => setTimeout(resolve, 5*1000)); //5 seconds

            expect(signatureRequest.auths.length).toBe(1);
            requestId = signatureRequest.requestId;
            submitChallengeId = signatureRequest.auths[0].challengeId;
        });
    });

    describe('submitGuardianSignatureChallenge', () => { 
        it('should fail to activate if invalid requestId', async ()=>{
            expect(recoveryByServiceGuardian.submitGuardianSignatureChallenge(
                "wrongrequestid", "wrongchallengeid", "wrongotp"
            )).rejects.toThrow("requestId not found");
        });

        it('should fail to activate if invalid otp', async ()=>{
            expect(recoveryByServiceGuardian.submitGuardianSignatureChallenge(
                requestId, submitChallengeId, "wrongotp"
            )).rejects.toThrow("Invalid challenge");
        });

        it('should succeed if correct subscriptionId and otp', async () => {
            const fetchResponse = await fetch('http://localhost:8025/api/v1/messages')
            const responseJson = await fetchResponse.json();
            const emails = responseJson['messages'];
            const lastEmail = emails[0];
            const regex = /-?\d{6}/gm;
            const otpRes = regex.exec(lastEmail['Snippet'] as string)
            if(otpRes == null){
               return 
            }
            const otp = otpRes[0]
            const submitChallengeResult = 
                await recoveryByServiceGuardian.submitGuardianSignatureChallenge(
                    requestId, submitChallengeId, otp
                );
            expect(submitChallengeResult.success).toBe(true);
            expect(submitChallengeResult.guardianAddress).toBe(
                guardianAddress.toLowerCase());

            recoveryGuardianAddress = 
                submitChallengeResult.guardianAddress as string;
            recoveryGuardianSignature =
                submitChallengeResult.guardianSignature as string;
        });
    });

    describe('createAndExecuteRecoveryRequest', () => { 
        it('should succeed to finalize the recovery request', async () => {
            const recoveryRequest =
                await recoveryByServiceGuardian.createAndExecuteRecoveryRequest(
                    smartAccount.accountAddress,
                    [newOwnerPublicAddress],
                    1,
                    recoveryGuardianAddress,
                    recoveryGuardianSignature,
                    recoveryByGuardian.recoveryModuleAddress
                );
            const oldOwners = await smartAccount.getOwners(nodeUrl);
            expect(oldOwners).toStrictEqual(
                [firstOwnerPublicAddress, secondOwnerPublicAddress]
            )

            console.log("start waiting for recovery grace period");
            await new Promise(resolve => setTimeout(resolve, 4*60*1000)); //3 minutes
            console.log("stop waiting for recovery grace period");

            expect(await recoveryByGuardian.finalizeRecoveryRequest(
                recoveryRequest.id
            )).toBe(true);

            await new Promise(resolve => setTimeout(resolve, 20*1000)); //20 seconds
            const newOwners = await smartAccount.getOwners(nodeUrl);
            expect(newOwners).toStrictEqual(
                [newOwnerPublicAddress]
            )
        });
    });
});
